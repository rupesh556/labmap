import asyncio
import copy
import json
import sqlite3
import time

import pytest

from app import cables, check, db, snmp, switches
from app.models import Lab
from test_api import LAB, anon, client, link  # noqa: F401  (fixtures)

LAN = {"id": "n1", "name": "LAN", "vlan": 10, "color": "#58a6ff"}
MAC = (0xAA, 0xBB, 0xCC, 0, 0, 1)


def bits(*ports):
    out = bytearray(8)
    for p in ports:
        out[(p - 1) // 8] |= 0x80 >> (p - 1) % 8
    return bytes(out)


def small_switch():
    """Four ports, where 3 and 4 form a LAG (interface 1000, bridge port 5) that is a trunk; plus a VLAN interface."""
    t = {}
    for i, name in [(1, b"g1"), (2, b"g2"), (3, b"g3"), (4, b"g4"), (1000, b"ch1")]:
        t[switches.IF_TYPE + (i,)] = 161 if i == 1000 else 6
        t[switches.IF_NAME + (i,)] = name
        t[switches.IF_OPER + (i,)] = 2 if i == 2 else 1
        t[switches.IF_HIGH_SPEED + (i,)] = 1000
    t[switches.IF_TYPE + (100000,)] = 136
    for number, index in enumerate((1, 2, 3, 4, 1000), 1):
        t[switches.BASE_PORT + (number,)] = index
        t[switches.PVID + (number,)] = {1: 10, 2: 20}.get(number, 1)
    t[switches.LAG_OF_PORT + (3,)] = t[switches.LAG_OF_PORT + (4,)] = 1000
    t[switches.VLAN_CURRENT_EGRESS + (0, 1)] = t[switches.VLAN_CURRENT_UNTAGGED + (0, 1)] = bits(5)
    for vlan, name, port in [(10, b"Office", 1), (20, b"", 2)]:
        t[switches.VLAN_NAME + (vlan,)] = name
        t[switches.VLAN_EGRESS + (vlan,)] = bits(port, 5)
        t[switches.VLAN_UNTAGGED + (vlan,)] = bits(port)
    t[switches.SEEN + (10, *MAC)] = 1
    t[switches.SEEN + (20, *MAC[:5], 9)] = 5
    t[switches.SEEN + (1, *MAC[:5], 7)] = 0
    return t


class Agent(asyncio.DatagramProtocol):
    """Answers GETBULK from a table. Drops answers with more than `limit` rows, as a switch with small buffers does."""

    def __init__(self, table, limit=100):
        self.rows, self.limit = sorted(table.items()), limit

    def connection_made(self, transport):
        self.transport = transport

    def datagram_received(self, data, addr):
        _, (_, community), (tag, pdu) = snmp._items(snmp._read(data, 0)[1])
        assert tag == snmp.GETBULK
        (_, rid), _, (_, count), (_, bindings) = snmp._items(pdu)
        count = int.from_bytes(count, "big")
        if community != b"public" or count > self.limit:
            return
        asked = snmp._parse_oid(snmp._items(snmp._items(bindings)[0][1])[0][1])
        body = b""
        for oid, v in [r for r in self.rows if r[0] > asked][:count] or [(asked, None)]:
            value = snmp._tlv(0x82, b"") if v is None else snmp._int(v) if isinstance(v, int) else snmp._tlv(4, v)
            body += snmp._tlv(0x30, snmp._oid(oid) + value)
        pdu = snmp._tlv(snmp.RESPONSE, snmp._tlv(2, rid) + snmp._int(0) * 2 + snmp._tlv(0x30, body))
        self.transport.sendto(snmp._tlv(0x30, snmp._int(1) + snmp._tlv(4, community) + pdu), addr)


def read(table, community="public", **agent):
    async def go():
        transport, _ = await asyncio.get_running_loop().create_datagram_endpoint(
            lambda: Agent(table, **agent), local_addr=("127.0.0.1", 0))
        try:
            return await switches.read("127.0.0.1", community, transport.get_extra_info("sockname")[1])
        finally:
            transport.close()
    return asyncio.run(go())


def test_answers_out_of_order():
    """Some firewalls don't sort their address table, and one that goes round must not keep LabMap busy for ever."""
    rows = [((1, 3, 9, 2), 0, 1), ((1, 3, 9, 7), 0, 1), ((1, 3, 9, 4), 0, 1)]

    async def go(reader, answers):
        async def bulk(_):
            return answers.pop(0)
        reader._bulk = bulk
        return await reader.walk((1, 3, 9))
    end = [((1, 3, 10, 1), 0, 1)]
    assert set(asyncio.run(go(snmp.Reader("127.0.0.1", "x"), [rows, end]))) == {(2,), (7,), (4,)}
    assert set(asyncio.run(go(snmp.Reader("127.0.0.1", "x"), [rows, rows]))) == {(2,), (7,), (4,)}


@pytest.fixture
def quick(monkeypatch):
    init = snmp.Reader.__init__
    monkeypatch.setattr(switches, "MEASURE", 0.05)
    monkeypatch.setattr(snmp.Reader, "__init__", lambda self, *a: init(self, *a, timeout=0.05, tries=4))


def test_request_bytes():
    # Checked against another SNMP implementation's encoding of the same request
    assert snmp.request("public", 300, (1, 3, 6, 1, 2, 1, 1000), 20).hex() == (
        "302602010104067075626c6963a5190202012c020100020114300d300b06072b0601020187680500")
    assert snmp._parse_oid(bytes.fromhex("2b06010201 8768")) == (1, 3, 6, 1, 2, 1, 1000)


def test_reads_access_trunk_and_lag():
    snap = read(small_switch())
    assert snap["vlans"] == {1: "", 10: "Office", 20: ""}
    got = {p["name"]: (p["untagged"], p["tagged"], p["up"], p["speed"]) for p in snap["ports"]}
    trunk = (1, [10, 20], True, 1000)
    assert got == {"g1": (10, [], True, 1000), "g2": (20, [], False, 1000), "g3": trunk, "g4": trunk}
    assert [p["seen"] for p in snap["ports"]] == [["aa:bb:cc:00:00:01"], [], ["aa:bb:cc:00:00:09"], ["aa:bb:cc:00:00:09"]]


def test_plain_mac_table_when_there_is_no_vlan_one():
    table = {k: v for k, v in small_switch().items() if k[: len(switches.SEEN)] != switches.SEEN}
    assert read({**table, switches.SEEN_PLAIN + MAC: 2})["ports"][1]["seen"] == ["aa:bb:cc:00:00:01"]


def test_absent_stack_units_are_left_out():
    table = small_switch()
    for i, name in [(1, b"1/e1"), (2, b"1/e2"), (3, b"2/e1"), (4, b"2/e2")]:
        table[switches.IF_NAME + (i,)] = name
        table[switches.IF_OPER + (i,)] = 6 if i > 1 else 1
    assert [p["name"] for p in read(table)["ports"]] == ["1/e1", "1/e2"]


def test_small_buffers_and_wrong_community(quick):
    assert len(read(small_switch(), limit=3)["ports"]) == 4
    with pytest.raises(snmp.SnmpError, match="No answer"):
        read(small_switch(), community="wrong")
    with pytest.raises(snmp.SnmpError, match="doesn't tell"):
        read({switches.IF_TYPE + (1,): 6})


def test_apply_keeps_what_the_user_drew():
    doc = copy.deepcopy(LAB)
    doc["devices"][0]["ports"][0]["uplink"] = True
    snap = read(small_switch())
    lab = switches.apply(doc, "a", snap)
    ports = lab["devices"][0]["ports"]
    assert [(p["id"], p["name"], p["mode"]) for p in ports[:2]] == [("p1", "g1", "access"), ("p2", "g2", "access")]
    assert [p["name"] for p in ports] == ["g1", "g2", "g3", "g4", "wifi"]
    assert ports[0]["uplink"] and ports[0]["untagged"] == "n1" and lab["links"][0]["a"]["port"] == "p1"
    assert {n["vlan"]: n["name"] for n in lab["networks"]} == {10: "LAN", 1: "VLAN 1", 20: "VLAN 20"}
    assert ports[2]["mode"] == "trunk" and len(ports[2]["tagged"]) == 2

    ports[0]["name"] = "Desk"
    assert switches.apply(lab, "a", snap) == lab  # nothing new: nothing changes, and the name stays
    snap["ports"][0] |= {"untagged": 20}
    after = switches.apply(lab, "a", snap)["devices"][0]["ports"][0]
    assert (after["name"], after["untagged"]) == ("Desk", ports[1]["untagged"])


@pytest.fixture
def real_switch(client, monkeypatch):  # noqa: F811
    """Device a at 10.0.0.2 follows a pretend switch, whose answer the test can change."""
    switches.results.clear()
    snap = read(small_switch())

    async def answer(ip, community):
        assert (ip, community) == ("10.0.0.2", "secret-word")
        return copy.deepcopy(snap)
    monkeypatch.setattr(switches, "read", answer)
    doc = copy.deepcopy(LAB)
    doc["devices"][0]["ip"] = "10.0.0.2"
    doc["devices"][1]["mac"] = "aa:bb:cc:00:00:01"
    client.put("/api/lab", json={"rev": 1, "doc": doc})
    yield snap
    switches.results.clear()


def test_following_a_switch(client, real_switch):  # noqa: F811
    r = client.put("/api/switches/a", json={"community": "secret-word"})
    assert r.status_code == 200 and "secret-word" not in r.text
    state = r.json()["switches"]["a"]
    assert state["error"] == "" and state["read"] and state["up"] == {"1": True, "2": False, "3": True, "4": True}
    assert state["seen"]["1"] == {"count": 1, "names": ["b"], "neighbour": ""}
    assert "secret-word" not in client.get("/api/lab").text

    # The switch changes while the user, who hasn't seen that yet, saves something else
    before = client.get("/api/lab").json()
    real_switch["ports"][1] |= {"untagged": 10}
    assert client.post("/api/switches/a/read").json()["rev"] == before["rev"] + 1
    before["doc"]["devices"][2]["name"] = "renamed"
    assert client.put("/api/lab", json=before).status_code == 200
    client.post("/api/switches/a/read")
    now = client.get("/api/lab").json()["doc"]
    assert now["devices"][2]["name"] == "renamed" and now["devices"][0]["ports"][1]["untagged"] == "n1"
    # Two users are still a conflict
    assert client.put("/api/lab", json=before).status_code == 409

    # What it said last stays in view, also after a restart
    left = client.delete("/api/switches/a").json()["switches"]["a"]
    assert left["following"] is False and left["up"] == state["up"] and left["seen"] == state["seen"]
    switches.load()
    assert client.get("/api/sync").json()["switches"]["a"] == left
    assert client.post("/api/switches/a/read").status_code == 404


def test_a_failed_read_leaves_the_lab_alone(client, real_switch, monkeypatch):  # noqa: F811
    client.put("/api/switches/a", json={"community": "secret-word"})
    before = client.get("/api/lab").json()

    async def silent(*_):
        raise snmp.SnmpError("No answer")
    monkeypatch.setattr(switches, "read", silent)
    state = client.post("/api/switches/a/read").json()["switches"]["a"]
    assert state["error"] == "No answer" and state["read"] and state["up"]["1"] is True
    assert client.get("/api/lab").json() == before


def test_a_firewall_tells_its_subnets(client, monkeypatch, quick):  # noqa: F811
    ip4 = lambda *b: bytes(b)  # noqa: E731
    t = {switches.IF_TYPE + (1,): 6, switches.IF_NAME + (1,): b"X0", switches.IF_TYPE + (2,): 136, switches.IF_NAME + (2,): b"X0:V20",
         switches.IF_TYPE + (3,): 6, switches.IF_NAME + (3,): b"X1", switches.IF_MAC + (1,): bytes(MAC)}
    for ip, n, mask in [((192, 168, 1, 1), 1, ip4(255, 255, 255, 0)), ((192, 168, 20, 1), 2, ip4(255, 255, 254, 0)), ((8, 8, 4, 4), 3, ip4(255, 255, 255, 0))]:
        t[switches.IP_IFINDEX + ip] = n
        t[switches.IP_MASK + ip] = mask
    t[switches.IP_NEIGHBOURS + (2, 192, 168, 20, 9)] = bytes(MAC)
    snap = read(t)
    assert snap["ports"] == [] and snap["arp"] == {"192.168.20.9": "aa:bb:cc:00:00:01"} and snap["macs"] == ["aa:bb:cc:00:00:01"]
    assert snap["subnets"] == [{"cidr": "192.168.1.0/24", "ip": "192.168.1.1", "vlan": None, "tagged": False, "port": "X0"}, {"cidr": "192.168.20.0/23", "ip": "192.168.20.1", "vlan": 20, "tagged": True, "port": "X0"}]
    # The VLAN gets its subnet, and the ports drawn by hand stay
    lab = copy.deepcopy(LAB)
    lab["networks"][0] |= {"vlan": 20, "subnet": ""}
    after = switches.apply(lab, "a", snap)
    assert after["networks"][0]["subnet"] == "192.168.20.0/23" and [p["id"] for p in after["devices"][0]["ports"]] == ["p1", "p2", "w"]


def test_checking_once(client, real_switch, monkeypatch):  # noqa: F811
    client.put("/api/switches/a", json={"community": "secret-word"})
    assert client.get("/api/check").json() == {"auto": False, "running": False, "at": None, "changes": []}
    assert client.post("/api/check").json()["changes"] == []

    # The network changes, and nobody looks
    real_switch["ports"][0] |= {"untagged": 20, "up": False}
    before = client.get("/api/lab").json()
    monkeypatch.setattr(switches.asyncio, "sleep", (sleep := asyncio.sleep) and (lambda s: sleep(min(s, 0.01))))
    time.sleep(0.2)
    assert client.get("/api/lab").json() == before
    done = client.post("/api/check").json()
    assert done["at"] and done["changes"] == ["a port g1: VLAN 20 (was VLAN 10)", "a port g1: link is down"]
    assert client.get("/api/check").json() == done and client.post("/api/check").json()["changes"] == []

    # A save that didn't know yet what was read doesn't undo it
    before["doc"]["devices"][2]["name"] = "renamed"
    assert client.put("/api/lab", json=before).status_code == 200
    doc = client.get("/api/lab").json()["doc"]
    vlan = {n["id"]: n["vlan"] for n in doc["networks"]}
    assert doc["devices"][2]["name"] == "renamed" and vlan[doc["devices"][0]["ports"][0]["untagged"]] == 20

    # Unless it is told to keep checking
    real_switch["ports"][0] |= {"untagged": 10}
    monkeypatch.setattr(switches, "INTERVAL", 0)
    assert client.put("/api/check", json={"auto": True}).json()["auto"] is True
    until = time.time() + 5
    while time.time() < until and vlan.get(client.get("/api/lab").json()["doc"]["devices"][0]["ports"][0]["untagged"]) != 10:
        time.sleep(0.02)
    assert vlan[client.get("/api/lab").json()["doc"]["devices"][0]["ports"][0]["untagged"]] == 10


def test_what_changed():
    port = {"id": "1", "name": "1", "ifindex": 1, "untagged": None, "tagged": []}
    def picture(far, active):
        return {"doc": {"networks": [], "devices": [{"id": i, "name": i.upper(), "ports": [port]} for i in "abcf"],
                        "links": [link("x", ("a", "1"), (far, "1"))]}, "up": {}, "active": {"p": active}, "down": {"p": ["f"] if active == "a" else []}}
    old, new = picture("b", "f"), picture("c", "a")
    assert check.changes(old, new) == ["A has taken over from F", "F doesn't answer", "New cable: A port 1 to C port 1", "Cable gone: A port 1 to B port 1"]
    assert check.changes(old, old) == [] and check.changes(picture("b", None), new)[0] == "F doesn't answer"


def test_measures_the_data_on_each_port(quick):
    for oids, start in ((switches.OCTETS, 10**12), (switches.OCTETS_32, 2**32 - 1000)):  # the old counter starts again on the way
        t = small_switch() | {oids[0] + (1,): start, oids[1] + (1,): 5}

        class Busy(Agent):
            def datagram_received(self, data, addr):
                self.rows = [(o, (v + round((time.monotonic() - began) * 1_250_000)) % 2**32 if o == oids[0] + (1,) and oids is switches.OCTETS_32
                              else v + round((time.monotonic() - began) * 1_250_000) if o == oids[0] + (1,) else v) for o, v in self.table]
                super().datagram_received(data, addr)

        async def go():
            transport, agent = await asyncio.get_running_loop().create_datagram_endpoint(lambda: Busy(t), local_addr=("127.0.0.1", 0))
            agent.table = sorted(t.items())
            try:
                return await switches.read("127.0.0.1", "public", transport.get_extra_info("sockname")[1])
            finally:
                transport.close()
        began = time.monotonic()
        into, out = asyncio.run(go())["ports"][0]["traffic"]
        assert 7 < into < 13 and out == 0


def test_only_private_addresses_are_read(client, real_switch):  # noqa: F811
    got = client.get("/api/lab").json()
    got["doc"]["devices"][0]["ip"] = "8.8.8.8"
    client.put("/api/lab", json=got)
    state = client.put("/api/switches/a", json={"community": "x"}).json()
    assert "private" in state["switches"]["a"]["error"]


def test_switch_routes_need_a_login(anon):  # noqa: F811
    for method, path in [("GET", "/api/sync"), ("PUT", "/api/switches/a"), ("POST", "/api/switches/a/read"), ("DELETE", "/api/switches/a"),
                         ("GET", "/api/check"), ("POST", "/api/check"), ("PUT", "/api/check")]:
        assert anon.request(method, path, json={}).status_code == 401


def _dev(id, **extra):
    return {"id": id, "kind": "switch", "name": id, **extra}


@pytest.mark.parametrize("devices, wrong", [
    ([_dev("a", rack="r", u=1, height=2), _dev("b", rack="r", u=3)], None),
    ([_dev("a", rack="r", u=1, height=2), _dev("b", rack="r", u=2)], "share unit 2"),
    ([_dev("a", rack="r", u=4, height=2)], "does not fit"),
    ([_dev("a", rack="x")], "does not exist"),
    ([_dev("b"), _dev("a", rack="r", parent="b")], "can't be in a rack"),
])
def test_racks(devices, wrong):
    doc = {"devices": devices, "racks": [{"id": "r", "name": "Main", "units": 4}]}
    if wrong is None:
        Lab.model_validate(doc)
    else:
        with pytest.raises(ValueError, match=wrong):
            Lab.model_validate(doc)


def test_port_modes():
    port = {"id": "p", "name": "1", "tagged": ["n1"]}
    lab = Lab.model_validate({"networks": [LAN], "devices": [_dev("a", ports=[port])]})
    assert lab.devices[0].ports[0].mode == "trunk"  # labs from before modes
    with pytest.raises(ValueError, match="access port"):
        Lab.model_validate({"networks": [LAN], "devices": [_dev("a", ports=[{**port, "mode": "access"}])]})


def test_a_lab_from_the_first_version_opens(tmp_path, monkeypatch):
    path = tmp_path / "old.db"
    with sqlite3.connect(path) as con:
        con.execute("CREATE TABLE lab (id INTEGER PRIMARY KEY CHECK (id = 1), rev INTEGER NOT NULL, doc TEXT NOT NULL)")
        con.execute("INSERT INTO lab VALUES (1, 7, ?)", (json.dumps(LAB),))
    monkeypatch.setattr(db, "DB_PATH", path)
    db.init()
    db.init()
    rev, doc = db.load_lab()
    assert rev == 7 and Lab.model_validate(doc).devices[0].ports[0].mode == "access"
    assert db.save_lab(6, doc) is None and db.save_lab(7, doc) == 8


def snapshot(name, ports, lags=()):
    """A switch with MAC address `name` that sees {port: "macs"}, or {port: ("neighbour", "its port")} over LLDP."""
    lag = {p: 1000 for p in lags}
    return {"vlans": {10: "LAN"}, "macs": [name], "ports": [{
        "ifindex": i, "name": f"g{i}", "labels": [f"g{i}"], "group": lag.get(i, i), "up": True, "speed": 1000, "untagged": 10, "tagged": [],
        "seen": v.split() if isinstance(v := ports.get(i, ""), str) else [],
        "neighbour": {"mac": v[0], "name": "", "port": v[1]} if isinstance(v, tuple) else None} for i in range(1, 25)]}


def found(**snaps):
    return {frozenset([f"{a}{pa}", f"{b}{pb}"]) for a, pa, b, pb, _ in cables.find(snaps)}


def test_cables_from_mac_addresses():
    # The computer with LabMap (pc) is on A port 1. A 10 goes to B 4, B 7 goes to C 2; far switches never see A itself.
    a, b, c = snapshot("a", {1: "pc", 10: "b c x"}), snapshot("b", {4: "pc", 7: "c x"}), snapshot("c", {2: "pc", 5: "x"})
    assert found(A=a, B=b, C=c) == {frozenset(["A10", "B4"]), frozenset(["B7", "C2"])}
    # Two switches that both hang on a third one
    b, c = snapshot("b", {4: "pc c"}), snapshot("c", {2: "pc b"})
    assert found(A=snapshot("a", {1: "pc", 10: "b", 11: "c"}), B=b, C=c) == {frozenset(["A10", "B4"]), frozenset(["A11", "C2"])}


def test_cables_from_lldp():
    a = snapshot("a", {10: ("b", "G4"), 11: ("b", "g5"), 12: ("stranger", "1")}, lags=[10, 11])
    b = snapshot("b", {4: ("a", "g10"), 5: ("a", "g11")}, lags=[4, 5])
    assert found(A=a, B=b) == {frozenset(["A10", "B4"]), frozenset(["A11", "B5"])}
    assert all(c[4] for c in cables.find({"A": a, "B": b}))
    # A port id that fits no port: then the other side's own answer tells
    assert found(A=snapshot("a", {10: ("b", "?")}), B=snapshot("b", {4: ("a", "?")})) == {frozenset(["A10", "B4"])}
    # Another switch is in between, so the MAC addresses alone would mislead
    assert found(A=snapshot("a", {1: "pc", 10: ("stranger", "1")}), B=snapshot("b", {4: "pc a"})) == set()


def test_cables_are_drawn_moved_and_never_taken_from_the_user():
    doc = {**copy.deepcopy(LAB), "links": []}
    for d in "ab":
        doc = switches.apply(doc, d, snapshot(d, {}))
    wire = lambda *c: [(k["a"]["port"], k["b"]["port"]) for k in cables.draw(doc, [(*c, False)])["links"]]  # noqa: E731
    port = {(d["id"], p["ifindex"]): p["id"] for d in doc["devices"] for p in d["ports"]}
    assert wire("a", 10, "b", 4) == [(port["a", 10], port["b", 4])]
    assert wire("b", 4, "a", 10) == [(port["a", 10], port["b", 4])]
    assert wire("a", 10, "b", 5) == [(port["a", 10], port["b", 5])]
    Lab.model_validate(doc)
    doc["links"][0]["auto"] = False
    assert wire("a", 10, "b", 6) == [(port["a", 10], port["b", 5])]
    assert cables.conflicts(doc, [("a", 10, "b", 6, False)]) == [
        "a port g10 is connected to b port g6, but LabMap shows another cable there"]


def test_reads_lldp():
    table = small_switch()
    table[switches.BASE_MAC + (0,)] = bytes(MAC)
    for number, name in [(51, b"g1"), (52, b"g2")]:
        table[switches.LLDP_PORT_ID + (number,)] = name
    table[switches.LLDP_CHASSIS + (0, 52, 1)] = bytes([2, 0, 0, 0, 0, 9])
    table[switches.LLDP_REMOTE_PORT + (0, 52, 1)] = b"g4"
    table[switches.LLDP_REMOTE_NAME + (0, 52, 1)] = b"Upstairs"
    snap = read(table)
    assert snap["macs"] == ["aa:bb:cc:00:00:01"]
    assert [p["neighbour"] for p in snap["ports"]] == [None, {"mac": "02:00:00:00:00:09", "name": "Upstairs", "port": "g4"}, None, None]
