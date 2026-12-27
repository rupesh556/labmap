"""Keeps the ports and VLANs of managed switches in step with the real ones. Reads over SNMP, never writes to a switch."""

import asyncio
import ipaddress
import logging
import os
import secrets
import time
from typing import get_args

from . import cables, db, snmp
from .models import Lab, Port

INTERVAL = max(15, int(os.environ.get("LABMAP_SYNC_INTERVAL", "60")))
COLORS = ["#58a6ff", "#f0883e", "#56c271", "#c58af9", "#f2cc4b", "#ef6b73", "#3fc6cf", "#e889c0"]
SPEEDS = get_args(Port.model_fields["speed"].annotation)
log = logging.getLogger("uvicorn.error")

# IF-MIB
IF_TYPE = (1, 3, 6, 1, 2, 1, 2, 2, 1, 3)
IF_SPEED = (1, 3, 6, 1, 2, 1, 2, 2, 1, 5)
IF_OPER = (1, 3, 6, 1, 2, 1, 2, 2, 1, 8)
IF_NAME = (1, 3, 6, 1, 2, 1, 31, 1, 1, 1, 1)
IF_DESCR = (1, 3, 6, 1, 2, 1, 2, 2, 1, 2)
IF_HIGH_SPEED = (1, 3, 6, 1, 2, 1, 31, 1, 1, 1, 15)
IF_STACK = (1, 3, 6, 1, 2, 1, 31, 1, 2, 1, 3)
IF_MAC = (1, 3, 6, 1, 2, 1, 2, 2, 1, 6)
# LLDP-MIB: the switch's own port ids, and its neighbours by (time, local port, number)
LLDP_PORT_ID = (1, 0, 8802, 1, 1, 2, 1, 3, 7, 1, 3)
LLDP_CHASSIS = (1, 0, 8802, 1, 1, 2, 1, 4, 1, 1, 5)
LLDP_REMOTE_PORT = (1, 0, 8802, 1, 1, 2, 1, 4, 1, 1, 7)
LLDP_REMOTE_NAME = (1, 0, 8802, 1, 1, 2, 1, 4, 1, 1, 9)
# BRIDGE-MIB and Q-BRIDGE-MIB
BASE_MAC = (1, 3, 6, 1, 2, 1, 17, 1, 1)
BASE_PORT = (1, 3, 6, 1, 2, 1, 17, 1, 4, 1, 2)
VLAN_CURRENT_EGRESS = (1, 3, 6, 1, 2, 1, 17, 7, 1, 4, 2, 1, 4)
VLAN_CURRENT_UNTAGGED = (1, 3, 6, 1, 2, 1, 17, 7, 1, 4, 2, 1, 5)
VLAN_NAME = (1, 3, 6, 1, 2, 1, 17, 7, 1, 4, 3, 1, 1)
VLAN_EGRESS = (1, 3, 6, 1, 2, 1, 17, 7, 1, 4, 3, 1, 2)
VLAN_UNTAGGED = (1, 3, 6, 1, 2, 1, 17, 7, 1, 4, 3, 1, 4)
PVID = (1, 3, 6, 1, 2, 1, 17, 7, 1, 4, 5, 1, 1)
# Which MAC address was seen on which port, per VLAN; older switches only have the plain table
SEEN = (1, 3, 6, 1, 2, 1, 17, 7, 1, 2, 2, 1, 2)
SEEN_PLAIN = (1, 3, 6, 1, 2, 1, 17, 4, 3, 1, 2)
# IEEE8023-LAG-MIB: the LAG a port is in
LAG_OF_PORT = (1, 2, 840, 10006, 300, 43, 1, 2, 1, 1, 13)

ETHERNET, LAG = {6, 62, 69, 117}, 161
UP, NOT_PRESENT = 1, 6

# What the last read of each device gave: when, the error, and which ports have a link
results: dict[str, dict] = {}
# Cables between the switches, as they report them
found: list[cables.Cable] = []


def _bits(value) -> set[int]:
    """A PortList: the highest bit of the first byte is port 1."""
    return {i * 8 + b + 1 for i, byte in enumerate(value or b"") for b in range(8) if byte & 0x80 >> b}


def _text(value) -> str:
    text = value.decode("utf-8", "replace") if isinstance(value, bytes) else ""
    return "".join(c for c in text if c.isprintable()).strip()


def _mac(value) -> str:
    return ":".join(f"{b:02x}" for b in value) if isinstance(value, bytes) and len(value) == 6 and any(value) else ""


async def _neighbours(r: snmp.Reader, labels: dict[int, set[str]], base: dict[int, int]) -> dict[int, dict]:
    """What LLDP tells about the other end, by ifindex. A bonus too: LLDP may be off."""
    try:
        async with asyncio.timeout(10):
            chassis = await r.walk(LLDP_CHASSIS)
            if not chassis:
                return {}
            own, ports, names = [await r.walk(o) for o in (LLDP_PORT_ID, LLDP_REMOTE_PORT, LLDP_REMOTE_NAME)]
    except (snmp.SnmpError, TimeoutError):
        return {}
    found = {}
    for index, value in chassis.items():
        if len(index) != 3:
            continue
        # LLDP numbers ports its own way: go by the port's id first
        number, label = index[1], own.get((index[1],))
        same = [i for i, known in labels.items() if known & {_mac(label), _text(label).lower()} - {""}]
        here = same[0] if len(same) == 1 else number if number in labels else base.get(number)
        if here in labels:
            port = ports.get(index)
            found[here] = {"mac": _mac(value), "name": _text(names.get(index)), "port": _mac(port) or _text(port)}
    return found


async def _seen(r: snmp.Reader) -> dict[int, set[str]]:
    """The MAC addresses behind each bridge port. A bonus: without it the rest of the read still counts."""
    found: dict[int, set[str]] = {}
    try:
        async with asyncio.timeout(20):
            rows = await r.walk(SEEN) or await r.walk(SEEN_PLAIN)
    except (snmp.SnmpError, TimeoutError):
        return found
    for index, number in rows.items():
        if number and len(index) >= 6:
            found.setdefault(number, set()).add(_mac(bytes(index[-6:])))
    return found


async def read(ip: str, community: str, port: int = 161) -> dict:
    """The switch's ports and VLANs. Raises SnmpError rather than return half a picture."""
    async with snmp.Reader(ip, community, port) as r:
        types = {k[0]: v for k, v in (await r.walk(IF_TYPE)).items()}
        base = {k[0]: v for k, v in (await r.walk(BASE_PORT)).items()}
        names, descr, oper, speed, high, pvid, lag, macs = [
            {k[0]: v for k, v in (await r.walk(oid)).items()}
            for oid in (IF_NAME, IF_DESCR, IF_OPER, IF_SPEED, IF_HIGH_SPEED, PVID, LAG_OF_PORT, IF_MAC)
        ]
        base_mac = await r.walk(BASE_MAC)
        stack = await r.walk(IF_STACK)
        vlan_names = {k[0]: _text(v) for k, v in (await r.walk(VLAN_NAME)).items()}
        # The current table has VLANs the static one may leave out, such as the default VLAN; the static one is the configuration
        egress = {k[-1]: _bits(v) for k, v in (await r.walk(VLAN_CURRENT_EGRESS)).items()}
        untagged = {k[-1]: _bits(v) for k, v in (await r.walk(VLAN_CURRENT_UNTAGGED)).items()}
        egress |= {k[0]: _bits(v) for k, v in (await r.walk(VLAN_EGRESS)).items()}
        untagged |= {k[0]: _bits(v) for k, v in (await r.walk(VLAN_UNTAGGED)).items()}
        seen = await _seen(r)
        labels = {i: {_text(names.get(i)).lower(), _text(descr.get(i)).lower(), _mac(macs.get(i))} - {""}
                  for i, t in types.items() if t in ETHERNET}
        neighbours = await _neighbours(r, labels, base)

    vlans = sorted(v for v in egress if 1 <= v <= 4094)
    base_of = {index: number for number, index in base.items()}
    physical = sorted(i for i, t in types.items() if t in ETHERNET and i in base_of)
    # A stackable switch may also list the ports of stack units that aren't there
    text = {i: _text(names.get(i)) or _text(descr.get(i)) or str(base_of[i]) for i in physical}
    unit = {i: text[i].rpartition("/")[0] for i in physical}
    present = {unit[i] for i in physical if oper.get(i) != NOT_PRESENT}
    physical = [i for i in physical if unit[i] in present]
    if not physical or not vlans:
        raise snmp.SnmpError("The switch answers, but doesn't tell its ports and VLANs over SNMP")
    # A port in a LAG has no VLANs of its own: the LAG has them
    member_of = {i: a for i, a in lag.items() if a and a != i and types.get(a) == LAG}
    member_of |= {k[1]: k[0] for k in stack if len(k) == 2 and types.get(k[0]) == LAG and k[1] in types}

    ports = []
    for i in physical:
        number = base_of.get(member_of.get(i, i), base_of[i])
        members = [v for v in vlans if number in egress[v]]
        plain = [v for v in members if number in untagged.get(v, ())]
        tagged = [v for v in members if v not in plain]
        own = pvid.get(number)
        native = own if own in plain else plain[0] if plain else own if not tagged and own in vlans else None
        mbit = high.get(i) or (speed.get(i) or 0) // 1_000_000
        ports.append({
            "ifindex": i, "name": text[i][:20], "labels": sorted(labels[i]), "group": member_of.get(i, i),
            "neighbour": neighbours.get(i), "seen": sorted(seen.get(number, ())),
            "up": oper.get(i) == UP, "speed": mbit if mbit in SPEEDS else None,
            "untagged": native, "tagged": tagged,
        })
    return {"ports": ports, "vlans": {v: vlan_names.get(v, "") for v in vlans},
            "macs": sorted({_mac(m) for m in [*macs.values(), *base_mac.values()]} - {""})}


def apply(doc: dict, device_id: str, snap: dict) -> dict:
    """The lab with this device's ports and VLANs as the switch has them. Cables, uplink marks and port names stay the user's."""
    lab = Lab.model_validate(doc).model_dump()
    device = next((d for d in lab["devices"] if d["id"] == device_id), None)
    if device is None:
        return lab
    ids = {n["vlan"]: n["id"] for n in lab["networks"] if n["vlan"] is not None}
    for vlan, name in snap["vlans"].items():
        if vlan not in ids:
            ids[vlan] = secrets.token_hex(8)
            used = {n["color"] for n in lab["networks"]}
            color = next((c for c in COLORS if c not in used), COLORS[len(lab["networks"]) % len(COLORS)])
            lab["networks"].append({"id": ids[vlan], "name": name[:100] or f"VLAN {vlan}", "vlan": vlan, "subnet": "", "color": color})

    wired = [p for p in device["ports"] if p["type"] != "wifi"]
    known = {p["ifindex"]: p for p in wired if p["ifindex"] is not None}
    # Ports drawn by hand before the first read become the real ones, in order
    drawn = [p for p in wired if p["ifindex"] is None]
    synced = []
    for real in snap["ports"]:
        port = known.pop(real["ifindex"], None)
        if port is None:
            port = drawn.pop(0) if drawn else Port(id=secrets.token_hex(8), name="1").model_dump()
            port |= {"ifindex": real["ifindex"], "name": real["name"]}
        port["untagged"] = ids.get(real["untagged"])
        port["tagged"] = [ids[v] for v in real["tagged"]]
        port["mode"] = "trunk" if real["tagged"] else "access"
        port["speed"] = real["speed"] or port["speed"]
        synced.append(port)
    cabled = {(e["device"], e["port"]) for link in lab["links"] for e in (link["a"], link["b"])}
    left = [*known.values(), *(p for p in drawn if (device_id, p["id"]) in cabled)]
    device["ports"] = [*synced, *left, *(p for p in device["ports"] if p["type"] == "wifi")]
    return Lab.model_validate(lab).model_dump()


def _store(device_id: str, snap: dict) -> None:
    global found
    for _ in range(5):
        rev, doc = db.load_lab()
        inside = {d["id"] for d in doc["devices"] if d.get("parent")}
        # Only switches that answer now: an old answer could put a cable back where it was
        snaps = {i: r["snap"] for i, r in results.items() if r["snap"] and not r["error"]} | {device_id: snap}
        found = cables.find({i: s for i, s in snaps.items() if i not in inside})
        new = Lab.model_validate(cables.draw(apply(doc, device_id, snap), found)).model_dump()
        if new == Lab.model_validate(doc).model_dump() or db.save_synced(rev, new):
            return
    raise RuntimeError("the lab kept changing")


def targets(doc: dict) -> dict[str, tuple[str, str]]:
    communities = db.switch_communities()
    return {d["id"]: (d["ip"], communities[d["id"]]) for d in doc["devices"] if d["id"] in communities}


async def sync(device_id: str, ip: str, community: str) -> None:
    old = results.get(device_id, {})
    result = {"target": (ip, community), "checked": time.time(), "began": time.time(), "error": "", "read": old.get("read"), "up": {}, "seen": {}, "snap": None}
    try:
        if not ip or not ipaddress.IPv4Address(ip).is_private:
            raise snmp.SnmpError("Give the switch its private IP address first")
        snap = await asyncio.wait_for(read(ip, community), 60)
        await asyncio.to_thread(_store, device_id, snap)
        result |= {"read": time.time(), "up": {p["ifindex"]: p["up"] for p in snap["ports"]},
                   "seen": {p["ifindex"]: p["seen"] for p in snap["ports"] if p["seen"] or p["neighbour"]},
                   "neighbours": {p["ifindex"]: p["neighbour"] for p in snap["ports"]}, "snap": snap}
    except TimeoutError:
        result["error"] = "The switch answers too slowly"
    except (snmp.SnmpError, OSError) as e:
        result["error"] = str(e)
    except Exception:
        log.exception("Reading a switch failed")
        result["error"] = "The switch's answer couldn't be used; see the server log"
    results[device_id] = result


def read_again_soon() -> None:
    for r in results.values():
        r["checked"] = 0


async def sync_due(now: float) -> None:
    _, doc = await asyncio.to_thread(db.load_lab)
    wanted = await asyncio.to_thread(targets, doc)
    for gone in results.keys() - wanted.keys():
        del results[gone]
    due = [(i, t) for i, t in wanted.items()
           if i not in results or results[i]["target"] != t or now - results[i]["checked"] >= INTERVAL]
    limit = asyncio.Semaphore(8)

    async def one(device_id: str, target: tuple[str, str]) -> None:
        async with limit:
            await sync(device_id, *target)

    await asyncio.gather(*(one(*d) for d in due))


def _known_first(macs: list[str], names: dict[str, str]) -> list[str]:
    return [names.get(m, m) for m in sorted(macs, key=lambda m: m not in names)[:3]]


def _neighbour(n: dict | None, names: dict[str, str]) -> str:
    return " port ".join(filter(None, [names.get(n["mac"]) or n["name"] or n["mac"], n["port"]])) if n else ""


def state() -> dict:
    """For the browser: never the community."""
    rev, doc = db.load_lab()
    names = {h["mac"]: h["hostname"] or h["ip"] for h in db.list_discovered() if h["mac"]}
    names |= {d["mac"]: d["name"] for d in doc["devices"] if d["mac"]}
    device = {d["id"]: d["name"] for d in doc["devices"]}
    names |= {mac: device[i] for i, r in list(results.items()) if r["snap"] and i in device for mac in r["snap"]["macs"]}
    shown = {}
    for i in targets(doc):
        r = results.get(i, {})
        shown[i] = {"read": r.get("read"), "error": r.get("error", ""), "up": r.get("up", {}),
                    "seen": {p: {"count": len(macs), "names": _known_first(macs, names),
                             "neighbour": _neighbour(r["neighbours"].get(p), names)} for p, macs in r.get("seen", {}).items()}}
    return {"rev": rev, "switches": shown, "conflicts": cables.conflicts(doc, found)}


async def run() -> None:
    while True:
        try:
            await sync_due(time.time())
        except Exception:
            log.exception("Reading the switches failed")
        await asyncio.sleep(2)
