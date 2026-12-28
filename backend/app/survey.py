"""Maps the whole network in one go: the subnets, the devices, the switches and firewalls with their VLANs and cables,
and the way from the internet down to every device.

It only reads. Switches and firewalls it can read over SNMP are put in the diagram and followed; so are the routers
between this server and the internet. Other devices stay under Discover until somebody adds them.
"""

import asyncio
import ipaddress
import json
import logging
import re
import secrets
import time

from . import check, db, history, identify, scanner, snmp, subnets, switches
from .models import Device, Lab, Port

SYSTEM = (1, 3, 6, 1, 2, 1, 1)
IP_FORWARDING = (1, 3, 6, 1, 2, 1, 4, 1)
# Not sent to these: the community is a password of sorts, and they are no switches
NO_GEAR = {"phone", "pc", "printer", "nas", "camera"}
GEAR_MAKERS = re.compile(r"sonicwall|cisco|aruba|ubiquiti|netgear|tp-link|d-link|juniper|mikrotik|routerboard|extreme|ruckus|fortinet|zyxel|draytek", re.I)
FIREWALLS = re.compile(r"sonicwall|fortigate|fortinet|palo alto|sophos|watchguard|check ?point|pfsense|opnsense", re.I)
SHOWN_PER_PORT = 100

log = logging.getLogger("uvicorn.error")
progress: dict = {"running": False, "step": "", "error": ""}
_task: asyncio.Task | None = None


async def ask(ip: str, community: str, gateways: set[str], timeout: float = 1, tries: int = 2) -> dict | None:
    """Is this a switch, or a router or firewall? None when it doesn't answer. `kind` is empty when it is something else."""
    async with snmp.Reader(ip, community, 161, timeout, tries) as r:
        try:
            system = await r.walk(SYSTEM)
        except snmp.SnmpError:
            return None
        if not system:
            return None
        # It is there and lets us in: from here on an old switch gets its time
        r.timeout, r.tries = 3, 4

        async def table(oid: snmp.Oid) -> dict:
            try:
                return await r.walk(oid)
            except snmp.SnmpError:
                return {}
        ports = await table(switches.BASE_PORT)
        base = next(iter((await table(switches.BASE_MAC)).values()), None)
        own = sorted(".".join(map(str, i)) for i in await table(switches.IP_MASK) if len(i) == 4 and i[0] != 127)
        forwards = (await table(IP_FORWARDING)).get((0,)) == 1
    about = " ".join(switches._text(system.get((1, 0))).split())
    # Not every firewall says that it forwards, but then its name tells
    firewall = bool(FIREWALLS.search(about))
    if len(ports) >= 4 and not firewall:
        kind = "switch"
    elif firewall or (len(own) >= 2 and (ip in gateways or (forwards and "linux" not in about.lower()))):
        kind = "router"
    else:
        kind = ""
    name = switches._text(system.get((5, 0)))
    return {"ip": ip, "kind": kind, "name": name, "about": about[:200], "community": community,
            "same": switches._mac(base) if kind == "switch" and switches._mac(base) else f"{name} {own or ip}", "own": own}


async def _gear(communities: list[str], began: float) -> tuple[list[dict], list[dict]]:
    """Every switch and firewall that answers, once, also when it has an address in many VLANs. And what others said."""
    _, doc = await asyncio.to_thread(db.load_lab)
    hosts = [h for h in await asyncio.to_thread(db.list_discovered) if h["last_seen"] >= began]
    inside = {d["ip"] for d in doc["devices"] if d["parent"]}
    entered = {d["ip"] for d in doc["devices"] if d["ip"] and d["kind"] in ("switch", "router", "ap") and not d["parent"]}
    gateways = {s["gateway"] for s in await asyncio.to_thread(subnets.stored)} | set(subnets.hops())
    ips = [i for i in dict.fromkeys([*sorted(entered), *sorted(gateways - {""}), *(h["ip"] for h in hosts if h["kind"] not in NO_GEAR)]) if i not in inside]
    limit = asyncio.Semaphore(32)

    async def one(ip: str) -> dict | None:
        async with limit:
            for community in communities:
                if answer := await ask(ip, community, gateways):
                    return answer
        return None
    found: dict[str, dict] = {}
    others: list[dict] = []
    likely = entered | gateways | {h["ip"] for h in hosts if GEAR_MAKERS.search(h["maker"])}
    names = {h["ip"]: h["hostname"] or h["maker"] for h in hosts} | {d["ip"]: d["name"] for d in doc["devices"] if d["ip"]}
    for ip, g in zip(ips, await asyncio.gather(*map(one, ips))):
        if g and not g["kind"]:
            others.append({"ip": ip, "name": g["name"] or names.get(ip, ""), "answered": True, "about": g["about"][:100]})
        elif not g and communities and ip in likely:
            others.append({"ip": ip, "name": names.get(ip, ""), "answered": False, "about": ""})
        elif g:
            first = found.setdefault(g["same"], g)
            first.setdefault("ips", []).append(g["ip"])
    told = {ip for g in found.values() for ip in [*g["ips"], *g["own"]]}
    return list(found.values()), [o for o in others if o["ip"] not in told]


def _add(doc: dict, kind: str, name: str, **more) -> str:
    device = Device(id=secrets.token_hex(8), kind=kind, name=(name or more.get("ip") or kind)[:100], **more).model_dump()
    doc["devices"].append(device)
    return device["id"]


async def _gateways(gear: list[dict], began: float) -> set[str]:
    """The addresses that are the first router's own, although it didn't say so over SNMP."""
    _, doc = await asyncio.to_thread(db.load_lab)
    hosts = [h["ip"] for h in await asyncio.to_thread(db.list_discovered) if h["last_seen"] >= began]
    told = {ip for g in gear for ip in [*g["ips"], *g["own"]]}
    usual = {s["gateway"] for s in await asyncio.to_thread(subnets.stored)} | {ip for ip in hosts if scanner.looks_like_gateway(ip)}
    routers = {d["ip"] for d in doc["devices"] if d["kind"] == "router" and not d["parent"]}
    ask = sorted((usual | routers) - told - {""})
    return await subnets.on_the_first_router(ask, [ip for ip in hosts if ip not in ask and ip not in told])


def _combine(doc: dict, main: str, ips: set[str]) -> None:
    """Makes `ips` addresses of one device. Boxes that were only one of its addresses go; those somebody worked on stay."""
    device = {d["id"]: d for d in doc["devices"]}
    busy = {k[e]["device"] for k in doc["links"] for e in "ab"} | {p[k] for p in doc["pairs"] for k in ("primary", "standby")} \
        | {d["parent"] for d in doc["devices"]} | set(db.switch_communities())
    here = device[main]
    gone = set()
    for d in list(doc["devices"]):
        if d["id"] == main or d["ip"] not in ips:
            continue
        plain = d["kind"] in ("router", "other", "server") and d["name"] in (d["ip"], f"Router {d['ip']}") and not (d["notes"] or d["rack"] or d["parent"] or d["type"])
        if plain and d["id"] not in busy:
            doc["devices"].remove(d)
            gone.add(d["id"])
    # What the user told about those boxes is about this device
    for n in doc["networks"]:
        n["source"] = main if n["source"] in gone else n["source"]
    for d in doc["devices"]:
        d["uplinks"] = [u for u in dict.fromkeys(main if u in gone else u for u in d["uplinks"]) if u != d["id"]]
    taken = {d["ip"] for d in doc["devices"]} | {ip for d in doc["devices"] if d["id"] != main for ip in d["addresses"]}
    here["addresses"] = sorted({*here["addresses"], *ips} - taken, key=lambda ip: tuple(map(int, ip.split("."))))[:500]


def enter(gear: list[dict], hops: list[str], gateways: set[str] = frozenset()) -> set[str]:
    """Puts what was found in the diagram and follows it. Returns the devices that are new. What is there already stays."""
    for _ in range(5):
        rev, doc = db.load_lab()
        doc = Lab.model_validate(doc).model_dump()
        before = json.dumps(doc)
        by_ip = {ip: d["id"] for d in doc["devices"] for ip in d["addresses"]} | {d["ip"]: d["id"] for d in doc["devices"] if d["ip"]}
        follow, new = {}, set()
        for g in gear:
            i = next((by_ip[ip] for ip in [*g["ips"], *g["own"]] if ip in by_ip), None)
            if i is None:
                i = _add(doc, g["kind"], g["name"], ip=g["ip"], model=g["about"], check={"method": "ping"})
                new.add(i)
            follow[i] = g["community"]
            by_ip |= dict.fromkeys([*g["ips"], *g["own"]], i)
        hosts = {h["ip"]: h for h in db.list_discovered()}
        for hop in hops:
            if hop not in by_ip:
                h = hosts.get(hop, {"hostname": "", "mac": ""})
                same = next((d["id"] for d in doc["devices"] if h["mac"] and d["mac"] == h["mac"]), None)
                by_ip[hop] = same or _add(doc, "router", h["hostname"].split(".")[0] or f"Router {hop}", ip=hop, mac=h["mac"], check={"method": "ping"})
                if not same:
                    new.add(by_ip[hop])
        if hops and not any(d["kind"] == "internet" for d in doc["devices"]):
            new.add(_add(doc, "internet", "Internet"))
        for g in gear:
            if g["kind"] == "router":
                _combine(doc, by_ip[g["ip"]], {ip for ip in [*g["ips"], *g["own"]] if ipaddress.IPv4Address(ip).is_private})
        if hops and gateways:
            _combine(doc, by_ip[hops[0]], set(gateways))
        if json.dumps(doc) == before or db.save_lab(rev, Lab.model_validate(doc).model_dump()) is not None:
            for i, community in follow.items():
                db.set_switch(i, community)
            return new
    raise RuntimeError("the lab kept changing")


def edge_of(doc: dict) -> dict[str, tuple[str, dict]]:
    """Where each MAC address is plugged in: the switch port that sees it and has no cable to another switch."""
    port = {(d["id"], p["ifindex"]): p for d in doc["devices"] for p in d["ports"] if p["ifindex"] is not None}
    top = {d["id"] for d in doc["devices"] if not d["parent"]}
    cabled = {(k[e]["device"], k[e]["port"]) for k in doc["links"] for e in "ab"}
    best: dict[str, tuple[int, str, dict]] = {}
    for i, r in list(switches.results.items()):
        if not r["snap"] or i not in top:
            continue
        # All ports of a LAG see the same: when one of them has a cable, so has the LAG
        uplinks = {p["group"] for p in r["snap"]["ports"] if (i, port.get((i, p["ifindex"]), {}).get("id")) in cabled}
        done = set()
        for p in r["snap"]["ports"]:
            if p["group"] in uplinks or p["group"] in done or (i, p["ifindex"]) not in port:
                continue
            done.add(p["group"])
            for mac in p["seen"]:
                # Seen on several switches: the port with the fewest others is the nearest one
                if mac not in best or len(p["seen"]) < best[mac][0]:
                    best[mac] = (len(p["seen"]), i, port[i, p["ifindex"]])
    return {mac: (i, p) for mac, (_, i, p) in best.items()}


def macs_of(d: dict) -> set[str]:
    r = switches.results.get(d["id"])
    return {d["mac"]} - {""} | set(r["snap"]["macs"] if r and r["snap"] else ())


def connect(new: set[str], hops: list[str]) -> None:
    """Draws the cables of the routers that were just added, and gives everything new its place."""
    for _ in range(5):
        rev, doc = db.load_lab()
        doc = Lab.model_validate(doc).model_dump()
        device = {d["id"]: d for d in doc["devices"]}
        edge = edge_of(doc)

        def cable(a: str, pa: str, b: str, pb: str) -> None:
            doc["links"].append({"id": secrets.token_hex(8), "a": {"device": a, "port": pa}, "b": {"device": b, "port": pb}, "label": "", "lacp": False, "auto": True})

        def port(d: dict, name: str, like: dict | None = None) -> str:
            p = Port(id=secrets.token_hex(8), name=name).model_dump()
            p |= {k: like[k] for k in ("mode", "speed", "untagged", "tagged")} if like else {}
            d["ports"].append(p)
            return p["id"]
        plugged = {(k[e]["device"], k[e]["port"]) for k in doc["links"] for e in "ab"}
        for i in new & device.keys():
            d = device[i]
            # Where all its networks are on one port, that is the port the switch is plugged into
            told = {s["port"] for s in ((switches.results.get(i) or {}).get("snap") or {}).get("subnets", []) if s.get("port")}
            lan = next(iter(told)) if len(told) == 1 else "LAN"
            # A cable that was only a guess is gone once the switches tell better: its port is free again
            free = next((p for p in d["ports"] if p["name"] in ("LAN", lan) and (i, p["id"]) not in plugged), None)
            at = next((edge[m] for m in sorted(macs_of(d)) if m in edge and edge[m][0] != i), None)
            if d["kind"] == "router" and at and (free or not d["ports"]):
                if free:
                    d["ports"].remove(free)
                cable(i, port(d, lan, at[1]), at[0], at[1]["id"])
        cabled = {k[e]["device"] for k in doc["links"] for e in "ab"}
        internet = next((d for d in doc["devices"] if d["kind"] == "internet" and d["id"] in new), None)
        last = _by_ip(doc).get(hops[-1]) if hops else None
        if internet and last and last["id"] in new and last["kind"] == "router" and internet["id"] not in cabled:
            cable(internet["id"], port(internet, "1"), last["id"], port(last, "WAN"))
        _place(doc, new)
        if not new or db.save_lab(rev, Lab.model_validate(doc).model_dump()) is not None:
            return
    raise RuntimeError("the lab kept changing")


async def join(ip: str, community: str) -> dict:
    """Connects one switch or firewall by its address, and reads it. Raises ValueError with what is wrong."""
    g = await ask(ip, community, {ip}, 2, 3)
    if g is None:
        if await scanner.answers(ip):
            raise ValueError(f"{ip} is there, but doesn't answer over SNMP. Check on the device that SNMP v2c is on, that the community is exactly this one, "
                             "and that this server may ask.")
        raise ValueError(f"Nothing answers at {ip}. Check the address, and that this server can reach it.")
    if not g["kind"]:
        raise ValueError(f"{ip} answers over SNMP, but doesn't tell ports or subnets as a switch or firewall does. It says it is: {g['about'] or g['name'] or 'nothing'}")
    await asyncio.to_thread(enter, [g | {"ips": [ip]}], [])
    device_id = await asyncio.to_thread(_settle, ip, g["kind"])
    await asyncio.to_thread(db.set_switch, device_id, community)
    await switches.sync(device_id, ip, community)
    # A firewall gets its cable once the switch it is plugged into is read, whichever of the two came first
    _, doc = await asyncio.to_thread(db.load_lab)
    followed = switches.targets(doc)
    await asyncio.to_thread(connect, {d["id"] for d in doc["devices"] if d["id"] in followed and d["kind"] == "router"}, [])
    found = await asyncio.to_thread(subnets.stored)
    subnets.told(found)
    await asyncio.to_thread(db.set_setting, "subnets", json.dumps(found))
    _, doc = await asyncio.to_thread(db.load_lab)
    return next(r for r in reading(Lab.model_validate(doc).model_dump(), []) if r["id"] == device_id)


def _settle(ip: str, kind: str) -> str:
    """The address that was typed is the one to ask, and the device is what it says it is. Returns its id."""
    for _ in range(5):
        rev, doc = db.load_lab()
        doc = Lab.model_validate(doc).model_dump()
        d = next((d for d in doc["devices"] if d["ip"] == ip), None) or next(d for d in doc["devices"] if ip in d["addresses"])
        before = json.dumps(doc)
        if d["ip"] != ip:
            d["addresses"] = [a for a in dict.fromkeys([d["ip"], *d["addresses"]]) if a and a != ip]
            d["ip"] = ip
        if d["kind"] != kind:
            d |= {"kind": kind, "type": None}
        if kind == "router" and not any(x["kind"] == "internet" for x in doc["devices"]):
            d["uplinks"] = [_add(doc, "internet", "Internet")]
        if json.dumps(doc) == before or db.save_lab(rev, Lab.model_validate(doc).model_dump()) is not None:
            return d["id"]
    raise RuntimeError("the lab kept changing")


def _place(doc: dict, new: set[str]) -> None:
    old = [d for d in doc["devices"] if d["id"] not in new and not d["parent"]]
    top = max((d["y"] for d in old), default=-420) + 420
    left = min((d["x"] for d in old), default=0)
    rows: dict[int, list[str]] = {}

    def walk(node: dict, depth: int) -> None:
        if node["id"] in new:
            rows.setdefault(depth, []).append(node["id"])
        for c in node["children"]:
            walk(c, depth + 1)
    for root in tree(doc)["roots"]:
        walk(root, 0)
    device = {d["id"]: d for d in doc["devices"]}
    placed = {i for row in rows.values() for i in row}
    rows.setdefault(max(rows, default=0) + 1, []).extend(sorted(new & device.keys() - placed))
    for n, depth in enumerate(sorted(rows)):
        x = left
        for i in rows[depth]:
            device[i] |= {"x": x, "y": top + n * 400}
            # A switch is as wide as its ports
            x += max(420, len(device[i]["ports"]) * 27 + 200)


def _by_ip(doc: dict) -> dict[str, dict]:
    """Devices by every address they have: a firewall has one in each VLAN."""
    found = {}
    for d in doc["devices"]:
        r = switches.results.get(d["id"])
        for ip in [d["ip"], *d["addresses"], *(s["ip"] for s in (r["snap"].get("subnets", []) if r and r["snap"] else []))]:
            if ip:
                found.setdefault(ip, d)
    return found


def tree(doc: dict) -> dict:
    """From where data comes in to where it ends: internet, firewall, switches port by port, and the devices plugged into them."""
    device = {d["id"]: d for d in doc["devices"] if not d["parent"]}
    port = {(d["id"], p["id"]): p for d in device.values() for p in d["ports"]}
    vlan = {n["id"]: n["vlan"] for n in doc["networks"]}
    edge = edge_of(doc)
    hosts = db.list_discovered()
    by_mac = {h["mac"]: h for h in hosts if h["mac"]}
    arp = {mac: ip for ip, mac in subnets.arp().items()}

    near: dict[str, list[tuple]] = {i: [] for i in device}
    for k in doc["links"]:
        for here, far in ((k["a"], k["b"]), (k["b"], k["a"])):
            near[here["device"]].append((port[here["device"], here["port"]], far["device"], port[far["device"], far["port"]]))
    # In the diagram without a cable, but a switch sees it
    mine: dict[str, str] = {}
    for i, d in device.items():
        for mac in macs_of(d):
            mine[mac] = i
        at = next((edge[m] for m in sorted(macs_of(d)) if m in edge and edge[m][0] != i), None)
        if at and not near[i]:
            near[at[0]].append((at[1], i, None))
            near[i].append((None, at[0], at[1]))

    # As the user told, where the cables don't connect the two already
    group = {i: i for i in device}

    def top(i: str) -> str:
        while group[i] != i:
            i = group[i]
        return i
    for i, ends in near.items():
        for _, far, _ in ends:
            group[top(i)] = top(far)
    told = [(i, u) for i, d in device.items() for u in d["uplinks"] if u in device and top(i) != top(u)]
    for i, u in told:
        near[u].append((None, i, None))
        near[i].append((None, u, None))

    def vlans(p: dict | None) -> dict:
        if not p:
            return {"mode": None, "untagged": None, "tagged": []}
        return {"mode": p["mode"], "untagged": vlan.get(p["untagged"]), "tagged": sorted(v for t in p["tagged"] if (v := vlan.get(t)))}

    seen: set[str] = set()
    placed: set[str] = set()

    def node(i: str, above: dict | None = None, here: dict | None = None) -> dict:
        d = device[i]
        # The switch knows the VLANs best, whichever end it is at
        known = above if above and (above["untagged"] or above["tagged"]) else here
        return {"id": i, "name": d["name"], "kind": d["kind"], "ip": d["ip"], "port": above and above["name"], "own_port": here and here["name"],
                **vlans(known), "more": 0, "children": []}

    def grow(roots: list[dict]) -> None:
        queue = list(roots)
        while queue:
            n = queue.pop(0)
            for above, far, here in near[n["id"]]:
                if far not in seen:
                    seen.add(far)
                    child = node(far, above, here)
                    n["children"].append(child)
                    queue.append(child)

    def root(i: str) -> dict:
        seen.add(i)
        n = node(i)
        roots.append(n)
        grow([n])
        return n

    def find(i: str, among: list[dict]) -> dict | None:
        for n in among:
            if n["id"] == i:
                return n
            if got := find(i, n["children"]):
                return got
        return None
    roots: list[dict] = []
    for i, d in device.items():
        if d["kind"] == "internet" and i not in seen:
            root(i)
    # The routers this server's data really passes, where no cable tells
    known, above = _by_ip(doc), roots[0]["id"] if roots else None
    for hop in reversed(subnets.hops()):
        d = known.get(hop)
        if not d or d["id"] not in device:
            continue
        if d["id"] not in seen:
            parent = find(above, roots) if above else None
            if parent:
                seen.add(d["id"])
                parent["children"].append(node(d["id"]))
                grow([parent["children"][-1]])
            else:
                root(d["id"])
        above = d["id"]
    read = {i for i, r in switches.results.items() if r["snap"]}
    rank = {"router": 0, "switch": 1}
    for i in sorted(device, key=lambda i: (rank.get(device[i]["kind"], 2), -len(near[i]))):
        if i not in seen and (near[i] or i in read or device[i]["kind"] in rank):
            root(i)

    plugged: dict[tuple[str, str], tuple[dict, list[str]]] = {}
    for mac, (i, p) in edge.items():
        if mac not in mine:
            plugged.setdefault((i, p["id"]), (p, []))[1].append(mac)

    def leaves(n: dict) -> None:
        for c in n["children"]:
            leaves(c)
        order = [p["id"] for p in device[n["id"]]["ports"]]
        for (i, _), (p, macs) in plugged.items():
            if i != n["id"]:
                continue
            macs.sort(key=lambda m: (m not in by_mac, m))
            placed.update(macs)
            for mac in macs[:SHOWN_PER_PORT]:
                h = by_mac.get(mac, {"hostname": "", "ip": arp.get(mac, ""), "kind": "other", "maker": ""})
                n["children"].append({"id": "", "name": h["hostname"] or h["maker"] or "Unknown device", "kind": h["kind"], "ip": h["ip"], "mac": mac,
                                      "port": p["name"], "own_port": None, **vlans(p), "more": 0, "children": []})
            if len(macs) > SHOWN_PER_PORT:
                n["children"][-1]["more"] = len(macs) - SHOWN_PER_PORT
        place = {p["name"]: order.index(p["id"]) for p in device[n["id"]]["ports"]}
        n["children"].sort(key=lambda c: place.get(c["port"], -1))
    for r in roots:
        leaves(r)
    ips = {d["ip"] for d in doc["devices"]} | known.keys()
    return {"roots": roots, "unplaced": sum(h["mac"] not in placed and h["mac"] not in mine and h["ip"] not in ips and not h["hidden"] for h in hosts)}


async def _run(communities: list[str]) -> None:
    began = time.time()
    try:
        communities = list(dict.fromkeys([*communities, *(await asyncio.to_thread(db.switch_communities)).values()]))
        new: set[str] = set()
        ranges = ""  # all there is
        for _ in range(3):
            progress["step"] = "scan"
            scanner.start(ranges)
            await scanner._task
            if scanner.state["error"]:
                progress["error"] = scanner.state["error"]
                return
            progress["step"] = "ask"
            gear, others = await _gear(communities, began)
            hops = subnets.hops()
            gateways = await _gateways(gear, began)
            new |= await asyncio.to_thread(enter, gear, hops, gateways)
            progress["step"] = "read"
            while check.running:
                await asyncio.sleep(0.5)
            await check.check()
            await asyncio.to_thread(connect, new, hops)
            await asyncio.to_thread(_finish, began, gear, others, bool(communities))
            # The firewalls may have told of subnets nobody knew: there can be more switches in those
            ranges, room = "", scanner.MAX_ADDRESSES
            for s in subnets.stored():
                size = subnets.IPv4Network(s["cidr"]).num_addresses
                if s["scanned"] is None and s["sure"] and size <= min(room, subnets.LARGEST):
                    ranges, room = f"{ranges} {s['cidr']}", room - size
            if not ranges:
                break
        await history.remember(began)
    except asyncio.CancelledError:
        progress["error"] = "Stopped"
        raise
    except Exception:
        log.exception("Mapping the network failed")
        progress["error"] = "Mapping the network failed; see the server log"
    finally:
        progress.update(running=False, step="")


def _finish(began: float, gear: list[dict], others: list[dict], asked: bool) -> None:
    # Devices in other subnets than this server's: only the firewall knows their MAC addresses
    db.fill_macs({ip: (mac, identify.maker(mac)) for ip, mac in subnets.arp().items()})
    found = subnets.stored()
    subnets.told(found)
    subnets.add_vlans(found)
    db.set_setting("subnets", json.dumps(found))
    answered = {ip for g in gear for ip in [*g["ips"], *g["own"]]}
    unread = [{"ip": h["ip"], "name": h["hostname"] or h["maker"]} for h in db.list_discovered()
              if h["last_seen"] >= began and h["ip"] not in answered and GEAR_MAKERS.search(h["maker"])]
    db.set_setting("survey", json.dumps({"at": time.time(), "asked": asked, "gear": len(gear), "unread": unread[:50], "others": sorted(others, key=lambda o: o["answered"])[:60]}))


def start(communities: list[str]) -> None:
    global _task
    if progress["running"] or scanner.state["running"]:
        raise RuntimeError("A scan is already running")
    progress.update(running=True, step="scan", error="")
    _task = asyncio.create_task(_run(communities))


async def stop() -> None:
    if _task and not _task.done():
        await scanner.stop()
        _task.cancel()
        await asyncio.gather(_task, return_exceptions=True)
        progress.update(running=False, step="", error="Stopped")


def reading(doc: dict, others: list[dict]) -> list[dict]:
    """For every switch and firewall: does LabMap get its data, and if not, why."""
    followed = switches.targets(doc)
    rows, known = [], set()
    for d in doc["devices"]:
        r = switches.results.get(d["id"])
        if d["parent"] or (d["id"] not in followed and not (r and r["snap"])):
            continue
        known |= {d["ip"], *d["addresses"]}
        snap = (r and r["snap"]) or {}
        ports, vlans = len(snap.get("ports", [])), len(snap.get("vlans", {}))
        nets = snap.get("subnets", [])
        near = sum(1 for p in snap.get("ports", []) if p["neighbour"])
        got = [f"{ports} ports" if ports else "", f"{vlans} VLANs" if vlans else "",
               f"{len(nets)} subnets, {sum(s['vlan'] is not None for s in nets)} with a VLAN number" if nets and not ports else "",
               f"{near} {'neighbour' if near == 1 else 'neighbours'} by LLDP" if ports else ""]
        error = r["error"] if r else "Not read yet"
        rows.append({"id": d["id"], "ip": d["ip"], "name": d["name"], "ok": bool(snap) and not error, "text": error or ", ".join(filter(None, got)) or "It answers, but tells no ports, VLANs or subnets",
                     "read": r["read"] if r else None})
    for o in others:
        if o["ip"] not in known:
            rows.append({"id": "", "ip": o["ip"], "name": o["name"], "ok": False, "read": None,
                         "text": f"It answers, but doesn't look like a switch or firewall: {o['about'] or 'it gives no description'}" if o["answered"] else "No answer over SNMP"})
    return sorted(rows, key=lambda x: (not x["id"], x["ok"]))


def state() -> dict:
    from . import vlans  # which looks things up here
    _, doc = db.load_lab()
    doc = Lab.model_validate(doc).model_dump()
    last = json.loads(db.setting("survey") or '{"at": null, "asked": false, "gear": 0, "unread": []}')
    return progress | last | {"reading": reading(doc, last.pop("others", [])), "scan": scanner.state, "subnets": subnets.stored(), "known": bool(db.switch_communities()), "tree": tree(doc),
                              "vlans": vlans.compare(doc), "history": history.kept()}
