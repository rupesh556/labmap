"""Tells which device of a failover pair (two firewalls, say) is working, and remembers when the other one took over.

Works with any make, because it only looks from outside: which of the two answers, and at which
switch port the address they share is seen. It never logs in to either of them.
"""

import asyncio
import logging
import time

from . import checker, db, probe, scanner, switches

INTERVAL = 5
FAILURES = 3  # one lost ping is no failure

log = logging.getLogger("uvicorn.error")
# Per pair: who works (None when that can't be told), why, who is down, and whether the shared address answers
states: dict[str, dict] = {}
_misses: dict[tuple, int] = {}
# When somebody else began to work: what a switch told before that says nothing about now
_changed: dict[str, float] = {}


def decide(pair: dict, doc: dict, answers: dict[str, bool | None], mac: str, reads: dict[str, dict]) -> dict:
    """`answers`: does each device answer on its own address (None: not known). `reads`: what each followed switch told last."""
    device = {d["id"]: d for d in doc["devices"]}
    both = (pair["primary"], pair["standby"])
    name = {i: device[i]["name"] for i in both}
    port = {(d["id"], p["id"]): p for d in doc["devices"] for p in d["ports"]}

    # The switch ports the two are plugged into
    linked: dict[str, list[bool]] = {i: [] for i in both}
    seen: dict[str, str] = {}
    for link in doc["links"]:
        for here, far in ((link["a"], link["b"]), (link["b"], link["a"])):
            read, p = reads.get(here["device"]), port[here["device"], here["port"]]
            if far["device"] not in both or not read or p["ifindex"] not in read["up"]:
                continue
            linked[far["device"]].append(read["up"][p["ifindex"]])
            if mac and mac in read["macs"].get(p["ifindex"], ()):
                seen[far["device"]] = f"{device[here['device']]['name']} port {p['name']} sees the shared address, and {name[far['device']]} is plugged in there"

    down = [i for i in both if answers[i] is False or (answers[i] is None and linked[i] and not any(linked[i]))]
    macs = [i for i in both if mac and device[i]["mac"] == mac]
    active, reason = None, ""
    if len(down) == 2:
        reason = "Neither of the two answers"
    elif len(macs) == 1 and macs[0] not in down:
        active, reason = macs[0], f"The shared address answers with the MAC address of {name[macs[0]]}"
    elif len(seen) == 1 and next(iter(seen)) not in down:
        active, reason = next(iter(seen.items()))
    elif len(down) == 1:
        # Also when a switch still remembers the one that went away
        active = both[1] if down[0] == both[0] else both[0]
        reason = f"{name[down[0]]} doesn't answer"
    elif None in answers.values() and not any(linked.values()):
        reason = "Give each device an IP address of its own, different from the shared one"
    else:
        reason = "Both are on. To see which one works, enter the shared IP address, let LabMap follow the switch they are plugged into, and draw both cables"
    return {"active": active, "reason": reason, "down": down}


async def _answers(target: tuple) -> bool | None:
    if await checker.check(target) is not None:
        _misses[target] = 0
        return True
    _misses[target] = _misses.get(target, 0) + 1
    return False if _misses[target] >= FAILURES else None


def _reads(after: float) -> tuple[dict[str, dict], bool]:
    """What the followed switches told, and whether one of them still has to be read again."""
    good = {i: r for i, r in list(switches.results.items()) if r["snap"] and not r["error"]}
    return {i: {"up": r["up"], "macs": {p["ifindex"]: p["seen"] for p in r["snap"]["ports"]}}
            for i, r in good.items() if r["began"] > after}, any(r["began"] <= after for r in good.values())


async def _look(pair: dict, doc: dict, own: dict[str, tuple]) -> bool:
    """False when one of the two missed a ping, but not yet often enough to be sure."""
    device = {d["id"]: d for d in doc["devices"]}

    async def answer(i: str) -> tuple[bool | None, bool]:
        ip = device[i]["ip"]
        if not ip or ip == pair["ip"]:
            return None, False
        target = own.get(i) or (ip, "ping", None)
        got = await _answers(target)
        return got, got is None  # None here: it missed a ping, but not yet often enough

    async def shared() -> bool | None:
        return await probe.ping(pair["ip"], 2) is not None if pair["ip"] else None

    (a, a_wait), (b, b_wait), up = await asyncio.gather(answer(pair["primary"]), answer(pair["standby"]), shared())
    old = states.get(pair["id"])
    if a_wait or b_wait:
        if old:
            return False  # keep the last answer until it is sure
        new = {"active": None, "reason": "Checking…", "down": []}
    else:
        mac = scanner.arp_table().get(pair["ip"], "") if up else ""
        reads, waiting = _reads(_changed.get(pair["id"], 0))
        new = decide(pair, doc, {pair["primary"]: a, pair["standby"]: b}, mac, reads)
        if waiting and old and old["active"] and not new["active"] and not new["down"]:
            new = old | {"down": []}
    states[pair["id"]] = new = new | {"answers": up}
    if new != old:
        await asyncio.to_thread(db.keep_seen, "pair", pair["id"], new)
    if new["active"]:
        if await asyncio.to_thread(db.add_takeover, pair["id"], new["active"]):
            _changed[pair["id"]] = time.time()
            switches.read_again_soon()
    return not (a_wait or b_wait)


async def look() -> bool:
    _, doc = await asyncio.to_thread(db.load_lab)
    pairs = doc.get("pairs", [])
    for gone in states.keys() - {p["id"] for p in pairs}:
        del states[gone]
        await asyncio.to_thread(db.forget_seen, "pair", gone)
    own = checker.targets(doc)
    sure = await asyncio.gather(*(_look(p, doc, own) for p in pairs), return_exceptions=True)
    for result in sure:
        if isinstance(result, Exception):
            log.error("Looking at a failover pair failed: %r", result)
    return all(sure)


async def look_once() -> None:
    """Looks until it is sure who works, right after the switches were read."""
    _misses.clear()
    _changed.clear()  # what the switches told is new
    for _ in range(FAILURES):
        if await look():
            break


def load() -> None:
    """Takes up what was last seen, after a restart."""
    states.clear()
    states.update(db.load_seen("pair"))


def state() -> dict:
    history = db.takeovers()
    pairs = {p["id"] for p in db.load_lab()[1].get("pairs", [])}
    return {i: s | {"history": history.get(i, [])} for i, s in list(states.items()) if i in pairs}


async def run() -> None:
    while True:
        started = time.monotonic()
        try:
            if await asyncio.to_thread(db.setting, "auto") == "1":
                await look()
        except Exception:
            log.exception("Looking at the failover pairs failed")
        await asyncio.sleep(max(1, INTERVAL - (time.monotonic() - started)))
