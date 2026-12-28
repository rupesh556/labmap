"""Finds the subnets of the network by itself, so that nobody has to type them.

Asks, in this order: this server's own network cards and routes, the routers towards the internet, the switches and
firewalls LabMap follows, and the devices in the diagram. Then it tries the usual router addresses (.1 and .254),
and where those are silent, a few addresses that devices often have.
"""

import asyncio
import json
import re
import socket
from collections import Counter
from ipaddress import IPv4Address, IPv4Network
from pathlib import Path

from . import db, probe, switches

ROUTER_PORTS = (443, 80, 22)
# Where people put switches, servers, cameras and the first of their DHCP range
USUAL_HOSTS = (2, 3, 5, 10, 11, 20, 50, 100, 101, 150, 200, 250)
USUAL_NETS = (0, 1, 2, 10, 20, 50, 100)
LARGEST = 1024  # addresses in a subnet that is scanned whole
# Networks inside this server, such as Docker's
VIRTUAL = re.compile(r"lo$|docker|br-|veth|virbr|cni|flannel|lxc|lxd|podman")


def usable(net: IPv4Network) -> bool:
    return net.is_private and not net.is_loopback and not net.is_link_local and not net.is_unspecified \
        and not net.overlaps(IPv4Network("0.0.0.0/8")) and 8 <= net.prefixlen <= 30


def routes(text: str | None = None) -> list[tuple[str, IPv4Network, str]]:
    """This server's routes to private networks: card, network and router ("" when it is in the network itself)."""
    if text is None:
        try:
            text = Path("/proc/net/route").read_text()
        except OSError:
            return []

    def ip(word: str) -> IPv4Address:
        return IPv4Address(bytes.fromhex(word)[::-1])
    found = []
    for row in (line.split() for line in text.splitlines()[1:]):
        if len(row) < 8 or VIRTUAL.match(row[0]):
            continue
        net = IPv4Network(f"{ip(row[1])}/{ip(row[7])}", strict=False)
        if usable(net):
            found.append((row[0], net, "" if row[2] == "00000000" else str(ip(row[2]))))
    return found


def default_router(text: str | None = None) -> str:
    try:
        rows = [line.split() for line in (text or Path("/proc/net/route").read_text()).splitlines()[1:]]
    except OSError:
        return ""
    gateways = [str(IPv4Address(bytes.fromhex(r[2])[::-1])) for r in rows if len(r) > 7 and r[1] == r[7] == "00000000"]
    return next((g for g in gateways if IPv4Address(g).is_private), "")


def _own_ip(net: IPv4Network) -> str:
    """This server's address in `net`. Connecting a UDP socket only picks a route; it sends nothing."""
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
        try:
            s.connect((str(net[1]), 9))
            ip = s.getsockname()[0]
        except OSError:
            return ""
    return ip if IPv4Address(ip) in net else ""


def _inside_this_server(text: str | None = None) -> list[IPv4Network]:
    """The networks of Docker and the like on this server, which are not the user's."""
    try:
        rows = [line.split() for line in (text or Path("/proc/net/route").read_text()).splitlines()[1:]]
    except OSError:
        return []
    ip = lambda word: IPv4Address(bytes.fromhex(word)[::-1])  # noqa: E731
    return [IPv4Network(f"{ip(r[1])}/{ip(r[7])}", strict=False) for r in rows if len(r) > 7 and VIRTUAL.match(r[0]) and r[7] != "00000000"]


async def _try_everywhere(known: list[IPv4Network]) -> dict[str, str]:
    """An address that answers in each private network nobody told us about, and how it was found.

    First the usual router addresses. Many firewalls don't answer on those; then the devices behind them still may.
    All of 192.168.x.x and 172.16.x.x is tried, and what is around the known networks. The rest of 172.x and 10.x is too
    large for that: it is looked at here and there, and tried where something shows up.
    """
    near = {IPv4Network(f"{n[0]}/16", strict=False) for n in known if n.prefixlen >= 16} | {IPv4Network("192.168.0.0/16")}
    own = _inside_this_server()
    limit = asyncio.Semaphore(192)

    async def router(ip: str, hops: int) -> str:
        async with limit:
            # Twice: one lost ping must not hide a whole VLAN
            if await probe.ping(ip, 1, 2, hops) is not None or any([await probe.tcp(ip, p, 1, hops) is not None for p in ROUTER_PORTS]):
                return ip
        return ""

    async def host(ip: str, hops: int) -> str:
        async with limit:
            return ip if await probe.ping(ip, 1, 1, hops) is not None else ""
    found: dict[str, str] = {}

    async def look(nets: list[IPv4Network], far: bool, steps: list[tuple]) -> dict[str, str]:
        """Providers use 10.x and 172.x as well. What is `far` counts only on the first router itself, or right behind it."""
        nets = [n for n in nets if not any(n.overlaps(k) for k in [*known, *own])]
        out = {}
        for ask, places, how, hops in steps:
            got = {str(IPv4Network(f"{ip}/24", strict=False)): ip for ip in reversed(await asyncio.gather(*(ask(str(n[i]), hops if far else 64) for n in nets for i in places))) if ip}
            # Something that answers for every address, such as a firewall in between, tells nothing
            if len(got) > 100:
                break
            out |= {ip: how.format(ip) for ip in got.values()}
            nets = [n for n in nets if str(n) not in got]
        return out
    routers = (router, (1, 254), "A router answers at {}", 1)
    whole = [(*routers[:3], 2), (host, USUAL_HOSTS, "{} answers there", 2)]
    wifi = IPv4Network("172.16.0.0/16")
    sample = [IPv4Network(f"{a}.{b}.0/24") for a in [*(f"172.{x}" for x in range(17, 32)), *(f"10.{x}" for x in range(256))]
              if IPv4Network(f"{a}.0.0/16") not in near for b in USUAL_NETS]
    seen = await look(sample, True, [(host, (1,), "A router answers at {}", 1)])
    for block in sorted(near | {wifi}):
        found |= await look(list(block.subnets(new_prefix=24)), block not in near, whole)
    for block in sorted({IPv4Network(f"{ip}/16", strict=False) for ip in seen})[:6]:
        found |= seen | await look(list(block.subnets(new_prefix=24)), True, [routers])
    return found


async def find() -> list[dict]:
    """Every subnet found: its router, name and VLAN when known, how it was found, and whether its size is certain."""
    found: dict[IPv4Network, dict] = {}

    def add(net: IPv4Network, how: str, gateway: str = "", sure: bool = True, name: str = "", vlan: int | None = None) -> None:
        if not usable(net):
            return
        same = found.get(net)
        if same is None:
            # A guess gives way to what is certain, and is dropped where something is known already
            if not sure and any(net.overlaps(n) for n in found):
                same = next(f for n, f in found.items() if net.overlaps(n))
                if gateway and IPv4Address(gateway) in IPv4Network(same["cidr"]):
                    same["gateway"] = same["gateway"] or gateway
                return
            for guess in [n for n, f in found.items() if sure and not f["sure"] and n.overlaps(net)]:
                gateway = gateway or found.pop(guess)["gateway"]
                found.pop(guess, None)
            same = found[net] = {"cidr": str(net), "gateway": "", "name": "", "vlan": None, "how": how, "sure": sure}
        for key, value in (("gateway", gateway), ("name", name), ("vlan", vlan)):
            same[key] = same[key] or value

    def around(ip: str) -> IPv4Network:
        return IPv4Network(f"{ip}/24", strict=False)

    router = default_router()
    for _, net, gateway in routes():
        inside = router if router and IPv4Address(router) in net else ""
        add(net, "This server is in it" if not gateway else f"This server has a route to it through {gateway}", inside)
    _, doc = await asyncio.to_thread(db.load_lab)
    device = {d["id"]: d for d in doc["devices"]}
    for i, r in list(switches.results.items()):
        if i in device and r["snap"]:
            for s in r["snap"].get("subnets", []):
                gateway = s["ip"] if device[i]["kind"] == "router" else ""
                add(IPv4Network(s["cidr"]), f"{device[i]['name']} is in it", gateway, True, "", s["vlan"])
    for n in doc["networks"]:
        if n["subnet"]:
            add(IPv4Network(n["subnet"]), "Entered in LabMap", "", True, n["name"], n["vlan"])
    hops = []
    for hop in await probe.routers_on_the_way():
        # Providers run their own networks on 10.x and 172.x; past the first such router it's not this network any more
        if not hop.startswith("192.168.") and not any(IPv4Address(hop) in n for n in found):
            break
        hops.append(hop)
        add(around(hop), "On the way to the internet", hop, False)
    # A firewall that hides itself from traceroute is still the first one on the way
    db.set_setting("hops", json.dumps(([router] if router and router not in hops else []) + hops))
    for d in doc["devices"]:
        if d["ip"]:
            add(around(d["ip"]), f"{d['name']} is in it", d["ip"] if d["kind"] == "router" and d["ip"].endswith((".1", ".254")) else "", False)
        for ip in d.get("addresses", []):
            add(around(ip), f"{d['name']} is its gateway", ip, False)
    for ip, how in (await _try_everywhere(list(found))).items():
        add(around(ip), how, ip if ip.endswith((".1", ".254")) else "", False)
    async def gateway(net: IPv4Network, subnet: dict) -> None:
        own = await asyncio.to_thread(_own_ip, net)
        ends = [str(net[1]), str(net[-2])]
        answers = await asyncio.gather(*(probe.ping(ip, 1, 2) for ip in ends))
        subnet["gateway"] = next((ip for ip, ms in zip(ends, answers) if ms is not None and ip != own), "")
    await asyncio.gather(*(gateway(n, s) for n, s in found.items() if not s["gateway"]))
    return [found[n] for n in sorted(found)]


async def on_the_first_router(ips: list[str], others: list[str]) -> set[str]:
    """Which of these addresses are the first router's own: the gateways of the VLANs it serves.

    A ping that may pass no router still reaches the first router itself, whichever of its addresses it is sent to.
    Some firewalls let such a ping through all the same. Then `others`, which are ordinary devices, answer it too, and it
    tells nothing: in that case the usual gateway addresses are taken to be the firewall's.
    """
    near = [net for _, net, _ in routes()]
    ips = [ip for ip in ips if not any(IPv4Address(ip) in n for n in near)]
    others = [ip for ip in others if ip not in ips and not any(IPv4Address(ip) in n for n in near)][:8]
    limit = asyncio.Semaphore(64)

    async def answers(ip: str) -> bool:
        async with limit:
            return await probe.ping(ip, 1, 2, 1) is not None
    if any(await asyncio.gather(*map(answers, others))):
        return {ip for ip in ips if ip.endswith((".1", ".254"))}
    return {ip for ip, yes in zip(ips, await asyncio.gather(*map(answers, ips))) if yes}


def addresses(subnet: dict, known: set[str]) -> list[str]:
    """What to scan of a subnet: all of it, or in a very large one the parts where something is known to be."""
    net = IPv4Network(subnet["cidr"])
    if net.num_addresses <= LARGEST:
        return [str(ip) for ip in net.hosts()]
    points = {ip for ip in {*known, subnet["gateway"], _own_ip(net)} if ip and IPv4Address(ip) in net}
    parts = sorted({IPv4Network(f"{ip}/24", strict=False) for ip in points})[:4]
    return [str(ip) for p in parts for ip in p.hosts() if ip in net]


def arp() -> dict[str, str]:
    """The MAC addresses that followed switches and firewalls know, by IP. Also of subnets this server isn't in."""
    return {ip: mac for r in list(switches.results.values()) if r["snap"] for ip, mac in r["snap"].get("arp", {}).items()}


def add_vlans(subnets: list[dict]) -> None:
    """The VLAN of each subnet, from the access ports its devices are plugged into."""
    port_vlan = {mac: p["untagged"] for r in list(switches.results.values()) if r["snap"]
                 for p in r["snap"]["ports"] if p["untagged"] and not p["tagged"] for mac in p["seen"]}
    votes: dict[str, Counter] = {s["cidr"]: Counter() for s in subnets}
    for h in db.list_discovered():
        for s in subnets:
            if h["mac"] in port_vlan and IPv4Address(h["ip"]) in IPv4Network(s["cidr"]):
                votes[s["cidr"]][port_vlan[h["mac"]]] += 1
    for s in subnets:
        if s["vlan"] is None and votes[s["cidr"]]:
            s["vlan"] = votes[s["cidr"]].most_common(1)[0][0]


def told(subnets: list[dict]) -> None:
    """Adds the subnets that followed switches and firewalls have told since, with their VLANs."""
    _, doc = db.load_lab()
    router = {d["id"]: d["kind"] == "router" for d in doc["devices"]}
    for i, r in list(switches.results.items()):
        for s in (r["snap"] or {}).get("subnets", []) if i in router else []:
            net = IPv4Network(s["cidr"])
            same = next((x for x in subnets if IPv4Network(x["cidr"]) == net), None)
            if same is None:
                # A guess such as a /24 gives way to what the firewall says
                guesses = [x for x in subnets if not x["sure"] and IPv4Network(x["cidr"]).overlaps(net)]
                same = {"cidr": s["cidr"], "gateway": "", "name": "", "vlan": None, "how": "A switch or firewall is in it", "sure": True,
                        "scanned": min((x["scanned"] for x in guesses if x["scanned"]), default=None)}
                subnets[:] = [x for x in subnets if x not in guesses] + [same]
            elif not same["sure"]:
                same |= {"sure": True, "how": "A switch or firewall is in it"}
            same["vlan"] = same["vlan"] or s["vlan"]
            if router[i]:
                same["port"] = s.get("port") or same.get("port", "")
                same["gateway"] = same["gateway"] or s["ip"]
    subnets.sort(key=lambda s: IPv4Network(s["cidr"]))


def hops() -> list[str]:
    """The routers between this server and the internet, nearest first."""
    return json.loads(db.setting("hops") or "[]")


def stored() -> list[dict]:
    return json.loads(db.setting("subnets") or "[]")


def keep(scanned: list[dict], began: float, whole: bool) -> None:
    """Remembers what was scanned, and when: a device that was seen before that is offline now."""
    done = [s | {"scanned": began} for s in scanned]
    if not whole:
        nets = [IPv4Network(s["cidr"]) for s in done]
        old = [s | {"scanned": began} if any(IPv4Network(s["cidr"]).subnet_of(n) for n in nets) else s for s in stored()]
        covered = [IPv4Network(s["cidr"]) for s in old]
        done = old + [s for s, n in zip(done, nets) if usable(n) and not any(n.overlaps(c) for c in covered)]
    add_vlans(done)
    db.set_setting("subnets", json.dumps(sorted(done, key=lambda s: IPv4Network(s["cidr"]))))
