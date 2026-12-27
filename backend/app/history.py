"""What is different on the network since it was mapped the time before: devices, subnets, VLANs and cables."""

import asyncio
import json
import time
from ipaddress import IPv4Address, IPv4Network

from . import check, db, scanner, subnets, switches

KEPT = 20
MOST = 300  # changes of one mapping


def _picture(began: float, awake: set[int] = frozenset()) -> dict:
    """The network as this mapping found it. `awake`: devices that only answered when they were asked once more."""
    look = check._picture()
    doc = look["doc"]
    by_mac = {d["mac"]: d for d in doc["devices"] if d["mac"]}
    by_ip = {d["ip"]: d for d in doc["devices"] if d["ip"]}
    gateways = {ip for d in doc["devices"] for ip in d.get("addresses", [])}
    all_hosts = db.list_discovered()
    hosts = {}
    for h in all_hosts:
        # The gateways are the firewall again
        if (h["last_seen"] >= began or h["id"] in awake) and h["ip"] not in gateways:
            d = by_mac.get(h["mac"]) or by_ip.get(h["ip"])
            hosts[str(h["id"])] = {"name": d["name"] if d else h["hostname"] or h["maker"] or "Unknown device", "ip": h["ip"], "mac": h["mac"],
                                   "kind": d["kind"] if d else h["kind"], "device": d["id"] if d else ""}
    vlans, deaf = {}, []
    for i, r in list(switches.results.items()):
        if r["error"]:
            deaf.append(i)
        elif r["snap"]:
            vlans[i] = sorted({*r["snap"]["vlans"], *(s["vlan"] for s in r["snap"].get("subnets", []) if s["vlan"] is not None)})
    # Links go up and down all day with the PCs: only the VLANs of the ports count here
    return look | {"up": {i: {} for i in look["up"]}, "at": time.time(), "hosts": hosts, "last_id": max((h["id"] for h in all_hosts), default=0), "vlans": vlans, "deaf": deaf,
                   "subnets": [{k: s[k] for k in ("cidr", "gateway", "vlan")} | {"scanned": (s["scanned"] or 0) >= began} for s in subnets.stored()]}


def changes(old: dict, new: dict) -> list[dict]:
    found: list[dict] = []

    def tell(text: str, device: str = "") -> None:
        found.append({"kind": "network", "text": text, "device": device})

    nets = [[(IPv4Network(s["cidr"]), s) for s in p["subnets"]] for p in (old, new)]
    fresh = [n for n, _ in nets[1] if not any(n.overlaps(o) for o, _ in nets[0])]
    gone = [n for n, _ in nets[0] if not any(n.overlaps(o) for o, _ in nets[1])]

    def within(ip: str, among: list[IPv4Network]) -> bool:
        return any(IPv4Address(ip) in n for n in among)
    for n in fresh:
        count = sum(within(h["ip"], [n]) for h in new["hosts"].values())
        tell(f"New subnet: {n}, with {count} {'device' if count == 1 else 'devices'}")
    for n in gone:
        tell(f"Subnet gone: {n}")
    before = dict(nets[0])
    for n, s in nets[1]:
        was = before.get(n)
        if was is None:
            if n not in fresh:
                tell(f"Subnet {', '.join(str(o) for o, _ in nets[0] if o.overlaps(n))} is now {n}")
            continue
        for key, word in (("gateway", "gateway"), ("vlan", "VLAN")):
            if was[key] and s[key] and was[key] != s[key]:
                tell(f"{n}: the {word} is now {s[key]} (was {was[key]})")

    names = {d["id"]: d["name"] for p in (old, new) for d in p["doc"]["devices"]}
    both = old["vlans"].keys() & new["vlans"].keys() & names.keys()
    for word, a, b in (("is new on", old, new), ("is gone from", new, old)):
        on: dict[int, list[str]] = {}
        for i in both:
            for v in set(b["vlans"][i]) - set(a["vlans"][i]):
                on.setdefault(v, []).append(names[i])
        for v in sorted(on):
            tell(f"VLAN {v} {word} {', '.join(sorted(on[v]))}")
    now = {d["id"] for d in new["doc"]["devices"]}
    for i in sorted(now & old["vlans"].keys() & set(new["deaf"])):
        tell(f"{names[i]} could not be read over SNMP this time", i)
    for i in sorted(now & new["vlans"].keys() & set(old["deaf"])):
        tell(f"{names[i]} can be read over SNMP again", i)
    for text in check.changes(old, new):
        tell(text)

    # Only where both looked: a subnet that wasn't scanned says nothing about its devices
    looked = [[n for n, s in p if s["scanned"]] for p in nets]

    def fair(ip: str) -> bool:
        return within(ip, looked[0]) and within(ip, looked[1])

    def host(kind: str, h: dict, text: str = "") -> None:
        found.append({"kind": kind, "text": text or h["name"], "ip": h["ip"], "type": h["kind"], "device": h["device"] if h["device"] in now else ""})
    for i, h in new["hosts"].items():
        was = old["hosts"].get(i)
        if was is None:
            if fair(h["ip"]):
                host("new" if int(i) > old["last_id"] else "back", h)
        elif was["ip"] != h["ip"]:
            host("moved", h, f"{h['name']} (was {was['ip']})")
    for i, h in old["hosts"].items():
        if i not in new["hosts"] and fair(h["ip"]):
            host("gone", h)
    return found


async def remember(began: float) -> None:
    """After a mapping: notes what is different from the one before, and keeps the picture for the next one."""
    old = json.loads(await asyncio.to_thread(db.setting, "picture") or "null")
    new = await asyncio.to_thread(_picture, began)
    if old:
        # One more try before a device is called gone: phones sleep, and a ping gets lost
        taken = {h["ip"] for h in new["hosts"].values()}
        quiet = [(i, h["ip"]) for i, h in old["hosts"].items() if i not in new["hosts"] and h["ip"] not in taken][:1000]
        limit = asyncio.Semaphore(128)

        async def answers(ip: str) -> bool:
            async with limit:
                return await scanner.answers(ip)
        awake = {int(i) for (i, _), yes in zip(quiet, await asyncio.gather(*(answers(ip) for _, ip in quiet))) if yes}
        if awake:
            new = await asyncio.to_thread(_picture, began, awake)
        found = await asyncio.to_thread(changes, old, new)
        entry = {"at": new["at"], "since": old["at"], "changes": found[:MOST], "more": max(0, len(found) - MOST)}
        await asyncio.to_thread(db.set_setting, "history", json.dumps([entry, *kept()][:KEPT]))
    await asyncio.to_thread(db.set_setting, "picture", json.dumps(new))


def kept() -> list[dict]:
    """What each mapping found to be different, newest first."""
    return json.loads(db.setting("history") or "[]")
