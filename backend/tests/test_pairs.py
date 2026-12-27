import asyncio
import time

import pytest
from test_api import anon, client  # noqa: F401  (fixtures)

from app import checker, db, pairs, probe, scanner, switches
from app.models import Lab

MAC = "00:e0:20:11:11:11"
PAIR = {"id": "p", "primary": "f1", "standby": "f2", "ip": "192.168.1.1"}


def _dev(id, kind="router", **extra):
    return {"id": id, "kind": kind, "name": id.upper(), "ports": [{"id": "1", "name": "1", "ifindex": 1 if kind == "switch" else None},
                                                               {"id": "2", "name": "2", "ifindex": 2 if kind == "switch" else None}], **extra}


def _link(id, fw, port):
    return {"id": id, "a": {"device": "sw", "port": port}, "b": {"device": fw, "port": "1"}}


def lab(**extra):
    return Lab.model_validate({
        "devices": [_dev("f1", ip="192.168.1.2"), _dev("f2", ip="192.168.1.3"), _dev("sw", "switch")],
        "links": [_link("a", "f1", "1"), _link("b", "f2", "2")], "pairs": [PAIR], **extra}).model_dump()


def decide(a, b, mac=MAC, at=None, up=(True, True), doc=None):
    reads = {"sw": {"up": {1: up[0], 2: up[1]}, "macs": {at: [MAC]} if at else {}}} if at or up != (True, True) else {}
    return pairs.decide(PAIR, doc or lab(), {"f1": a, "f2": b}, mac, reads)


def test_who_answers():
    assert decide(True, False)["active"] == "f1"
    assert decide(False, True)["active"] == "f2" and decide(False, True)["down"] == ["f1"]
    assert decide(False, False)["active"] is None and decide(True, True)["active"] is None


def test_the_switch_tells_while_both_are_on():
    assert decide(True, True, at=1)["active"] == "f1"
    assert decide(True, True, at=2)["active"] == "f2"
    assert "SW port 2" in decide(True, True, at=2)["reason"]
    # Without addresses of their own
    assert decide(None, None, at=2)["active"] == "f2"
    assert decide(None, None, up=(False, True))["active"] == "f2"
    # The switch still remembers the one that was switched off
    assert decide(False, True, at=1)["active"] == "f2"


def test_the_mac_address_of_one_of_them():
    doc = lab(devices=[_dev("f1", ip="192.168.1.2"), _dev("f2", ip="192.168.1.3", mac=MAC), _dev("sw", "switch")])
    assert decide(True, True, doc=doc)["active"] == "f2"


@pytest.mark.parametrize("wrong", [
    [PAIR | {"standby": "gone"}], [PAIR | {"standby": "f1"}], [PAIR, PAIR | {"id": "q", "primary": "sw"}], [PAIR | {"ip": "nonsense"}]])
def test_pairs_that_make_no_sense(wrong):
    with pytest.raises(ValueError):
        lab(pairs=wrong)


def test_a_takeover_is_noted_once_and_survives_a_restart(client, monkeypatch):  # noqa: F811
    alive = {"192.168.1.1", "192.168.1.2", "192.168.1.3"}

    async def ping(ip, *_):
        return 1.0 if ip in alive else None

    monkeypatch.setattr(probe, "ping", ping)
    monkeypatch.setattr(scanner, "arp_table", lambda: {})
    monkeypatch.setattr(pairs, "INTERVAL", 3600)
    monkeypatch.setattr(checker, "statuses", {})
    pairs.states.clear()
    pairs._misses.clear()
    rev = client.get("/api/lab").json()["rev"]
    assert client.put("/api/lab", json={"rev": rev, "doc": lab()}).status_code == 200

    def rounds(n):
        for _ in range(n):
            asyncio.run(pairs.look())
        return client.get("/api/pairs").json()["p"]

    assert rounds(1)["active"] is None  # both on, and nothing tells them apart
    alive.remove("192.168.1.3")
    assert rounds(3)["active"] == "f1"
    alive.add("192.168.1.3")
    alive.remove("192.168.1.2")
    db.add_takeover("p", "f1")
    assert [h["device"] for h in rounds(2)["history"]] == ["f1"]  # two lost pings are no failure
    state = rounds(3)
    assert state["active"] == "f2" and [h["device"] for h in state["history"]] == ["f2", "f1"]
    pairs.load()
    assert client.get("/api/pairs").json()["p"] == state  # what was seen last is still there after a restart
    pairs.states.clear()
    pairs._misses.clear()
    asyncio.run(pairs.look_once())
    assert client.get("/api/pairs").json()["p"]["active"] == "f2"  # one check is enough to be sure
    pairs.states.clear()
    pairs._misses.clear()
    assert rounds(1)["active"] is None and [h["device"] for h in rounds(3)["history"]] == ["f2", "f1"]
    # The first one is back, but the switch was last read before it failed
    alive.add("192.168.1.2")
    monkeypatch.setattr(scanner, "arp_table", lambda: {"192.168.1.1": MAC})
    snap = {"ports": [{"ifindex": 1, "seen": [MAC]}, {"ifindex": 2, "seen": []}]}
    read = {"up": {1: True, 2: True}, "snap": snap, "error": "", "checked": 0, "began": time.time() - 60}
    monkeypatch.setattr(switches, "results", {"sw": read})
    pairs._changed["p"] = time.time() - 30
    assert rounds(1)["active"] == "f2" and rounds(1)["down"] == []
    read["began"] = time.time()
    state = rounds(1)
    assert state["active"] == "f1" and len(state["history"]) == 3
    client.post("/api/logout")
    assert client.get("/api/pairs").status_code == 401
