"""Looks at the real network when asked, tells what changed since the last time, and leaves the picture alone in between.

With "keep checking" on, the switches and failover pairs are looked at all the time instead.
"""

import asyncio
import json
import time

from . import db, pairs, switches

running = False


def auto() -> bool:
    return db.setting("auto") == "1"


def set_auto(on: bool) -> None:
    db.set_setting("auto", "1" if on else "0")


def _picture() -> dict:
    _, doc = db.load_lab()
    return {"doc": doc, "up": {i: r["up"] for i, r in list(switches.results.items()) if r["snap"]},
            "down": {i: s["down"] for i, s in list(pairs.states.items())},
            "active": {i: s["active"] for i, s in list(pairs.states.items())}}


def changes(old: dict, new: dict) -> list[str]:
    """What is different on the network, in words. Not what was read for the first time."""
    before, after = [{d["id"]: d for d in p["doc"]["devices"]} for p in (old, new)]
    vlan = {n["id"]: f"VLAN {n['vlan']}" if n["vlan"] is not None else n["name"] for p in (old, new) for n in p["doc"]["networks"]}
    found = []

    for pair, active in new["active"].items():
        was = old["active"].get(pair)
        if active and was and active != was and active in after:
            found.append(f"{after[active]['name']} has taken over" + (f" from {before[was]['name']}" if was in before else ""))

    for pair, down in new["down"].items():
        if (was := old["down"].get(pair)) is not None:
            found += [f"{after[i]['name']} doesn't answer" for i in down if i not in was and i in after]
            found += [f"{after[i]['name']} answers again" for i in was if i not in down and i in after]

    def cables(doc: dict, device: dict) -> dict[frozenset, str]:
        port = {(d["id"], p["id"]): f"{d['name']} port {p['name']}" for d in device.values() for p in d["ports"]}
        return {frozenset((k[e]["device"], k[e]["port"]) for e in "ab"): " to ".join(port[k[e]["device"], k[e]["port"]] for e in "ab")
                for k in doc["links"]}

    a, b = cables(old["doc"], before), cables(new["doc"], after)
    found += [f"New cable: {text}" for ends, text in b.items() if ends not in a]
    found += [f"Cable gone: {text}" for ends, text in a.items() if ends not in b]

    def vlans(p: dict) -> str:
        parts = [vlan.get(p["untagged"], "no VLAN")] if p["untagged"] or not p["tagged"] else []
        tagged = sorted(vlan.get(t, "?") for t in p["tagged"])
        return ", ".join(parts + ([f"tagged {' '.join(tagged)}"] if tagged else []))

    for i in new["up"].keys() & old["up"].keys() & before.keys() & after.keys():
        ports = {p["id"]: p for p in before[i]["ports"]}
        for p in after[i]["ports"]:
            q, n = ports.get(p["id"]), p["ifindex"]
            if q is None or n is None or q["ifindex"] != n:
                continue
            if vlans(p) != vlans(q):
                found.append(f"{after[i]['name']} port {p['name']}: {vlans(p)} (was {vlans(q)})")
            if n in new["up"][i] and n in old["up"][i] and new["up"][i][n] != old["up"][i][n]:
                found.append(f"{after[i]['name']} port {p['name']}: link is {'up' if new['up'][i][n] else 'down'}")
    return found


async def check() -> None:
    """One look at everything. Raises RuntimeError when one is going on already."""
    global running
    if running:
        raise RuntimeError("A check is running already")
    running = True
    try:
        old = await asyncio.to_thread(_picture)
        await switches.sync_all()
        await pairs.look_once()
        new = await asyncio.to_thread(_picture)
        await asyncio.to_thread(db.set_setting, "last_check", json.dumps({"at": time.time(), "changes": changes(old, new)[:200]}))
    finally:
        running = False


def state() -> dict:
    last = json.loads(db.setting("last_check") or '{"at": null, "changes": []}')
    return {"auto": auto(), "running": running, **last}
