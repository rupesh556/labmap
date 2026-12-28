import asyncio
import copy
import threading
import time

import pytest

from app import check, db, identify, probe, scanner, snmp, subnets, survey, switches
from test_api import anon, client  # noqa: F401  (fixtures)

FW, CORE, FLOOR, PC, PHONE, CAM = [f"00:1b:00:00:00:0{i}" for i in range(1, 7)]
VLANS = {10: "Office", 20: "Wi-Fi"}


def port(n, seen=(), untagged=1, tagged=(), neighbour=None):
    return {"ifindex": n, "name": f"g{n}", "labels": [f"g{n}"], "group": n, "neighbour": neighbour, "seen": list(seen), "traffic": None,
            "up": bool(seen), "speed": 1000, "untagged": untagged, "tagged": list(tagged)}


SNAPS = {
    "192.168.1.1": {"ports": [], "vlans": {}, "macs": [FW], "arp": {"192.168.1.1": FW, "192.168.10.5": PC, "192.168.20.6": PHONE},
                    "subnets": [{"cidr": "192.168.1.0/24", "ip": "192.168.1.1", "vlan": None}, {"cidr": "192.168.10.0/24", "ip": "192.168.10.1", "vlan": 10},
                                {"cidr": "192.168.20.0/25", "ip": "192.168.20.1", "vlan": 20}]},
    "192.168.1.2": {"ports": [port(1, [FW], 1, [10, 20]), port(2, [FLOOR, PC, PHONE], 1, [10, 20], {"mac": FLOOR, "name": "", "port": "g8"}), port(3, [CAM], 1)],
                    "vlans": VLANS | {1: "Default"}, "macs": [CORE], "subnets": [], "arp": {}},
    "192.168.1.3": {"ports": [port(5, [PC], 10), port(6, [PHONE], 20), port(8, [CORE, FW, CAM], 1, [10, 20], {"mac": CORE, "name": "", "port": "g2"})],
                    "vlans": VLANS | {1: "Default"}, "macs": [FLOOR], "subnets": [], "arp": {}},
}
NAMES = {"192.168.1.1": "Firewall", "192.168.1.2": "Core", "192.168.1.3": "Floor 1"}


@pytest.fixture
def office(monkeypatch):
    """The firewall also has an address in VLAN 10. One community, which the firewall doesn't know unless `firewall` is on."""
    alive = {*SNAPS, "192.168.10.1", "192.168.10.5", "192.168.20.6"}
    office = {"firewall": True, "asked": [], "alive": alive, "snaps": copy.deepcopy(SNAPS)}

    async def ping(ip, *_):
        return 1.0 if ip in alive else None

    async def nothing(*_):
        return None

    async def name(ip):
        return ""

    async def routers():
        return ["192.168.1.1"]

    async def ask(ip, community, gateways):
        office["asked"].append(ip)
        same = "192.168.1.1" if ip == "192.168.10.1" else ip
        if community != "secret" or same not in SNAPS or (same == "192.168.1.1" and not office["firewall"]):
            return None
        return {"ip": ip, "kind": "router" if same == "192.168.1.1" else "switch", "name": NAMES[same], "about": "", "community": community, "same": same,
                "own": [s["ip"] for s in SNAPS[same]["subnets"]]}

    async def read(ip, community, port=161):
        if ip not in SNAPS or community != "secret":
            raise snmp.SnmpError("No answer")
        return office["snaps"][ip]
    monkeypatch.setattr(probe, "ping", ping)
    monkeypatch.setattr(probe, "tcp", nothing)
    monkeypatch.setattr(probe, "routers_on_the_way", routers)
    monkeypatch.setattr(identify, "hostname", name)
    monkeypatch.setattr(identify, "maker", lambda mac: "")
    monkeypatch.setattr(scanner, "arp_table", lambda: {"192.168.1.1": FW, "192.168.1.2": CORE, "192.168.1.3": FLOOR})
    monkeypatch.setattr(subnets, "routes", lambda: [("eth0", subnets.IPv4Network("192.168.1.0/24"), "")])
    monkeypatch.setattr(subnets, "default_router", lambda: "192.168.1.1")
    monkeypatch.setattr(survey, "ask", ask)
    monkeypatch.setattr(switches, "read", read)
    monkeypatch.setattr(switches, "results", {})
    monkeypatch.setattr(switches, "found", [])
    return office


def run(client, community="secret"):  # noqa: F811
    assert client.post("/api/survey", json={"community": community}).status_code == 200
    end = time.time() + 30
    while time.time() < end and client.get("/api/survey").json()["running"]:
        time.sleep(0.05)
    return client.get("/api/survey").json()


def lines(nodes, depth=0):
    return [x for n in nodes for x in [(depth, n["port"], n["name"], n["ip"], n["untagged"], n["tagged"]), *lines(n["children"], depth + 1)]]


def test_maps_the_whole_network(client, office):  # noqa: F811
    s = run(client)
    assert s["error"] == "" and s["gear"] == 3 and s["asked"] and s["known"]
    assert "secret" not in client.get("/api/survey").text
    assert {x["cidr"]: (x["vlan"], x["gateway"], x["sure"]) for x in s["subnets"]} == {
        "192.168.1.0/24": (None, "192.168.1.1", True), "192.168.10.0/24": (10, "192.168.10.1", True), "192.168.20.0/25": (20, "192.168.20.1", True)}
    # From the internet to the ends, port by port, with the VLANs
    assert lines(s["tree"]["roots"]) == [
        (0, None, "Internet", "", None, []),
        (1, "1", "Firewall", "192.168.1.1", None, []),
        (2, "LAN", "Core", "192.168.1.2", 1, [10, 20]),
        (3, "g2", "Floor 1", "192.168.1.3", 1, [10, 20]),
        (4, "g5", "Unknown device", "192.168.10.5", 10, []),
        (4, "g6", "Unknown device", "192.168.20.6", 20, []),
        (3, "g3", "Unknown device", "", 1, []),
    ]
    # VLAN 20 was only known after the firewall had told, and was scanned all the same
    assert all(x["scanned"] for x in s["subnets"]) and "192.168.20.6" in {h["ip"] for h in client.get("/api/discovered").json()}
    assert {h["ip"]: h["mac"] for h in client.get("/api/discovered").json()}["192.168.10.5"] == PC and s["tree"]["unplaced"] == 0
    doc = client.get("/api/lab").json()["doc"]
    assert sorted(d["name"] for d in doc["devices"]) == ["Core", "Firewall", "Floor 1", "Internet"] and len(doc["links"]) == 3
    assert {n["vlan"]: n["subnet"] for n in doc["networks"]}[10] == "192.168.10.0/24"
    # Again, now with the saved community: nothing twice
    again = run(client, "")
    assert again["gear"] == 3 and lines(again["tree"]["roots"]) == lines(s["tree"]["roots"])
    assert client.get("/api/lab").json()["doc"] == doc


def test_what_was_drawn_before_stays(client, office):  # noqa: F811
    mine = [{"id": "me", "kind": "switch", "name": "My core", "ip": "192.168.1.2", "x": 5, "y": 6}, {"id": "fw", "kind": "router", "name": "My firewall", "ip": "192.168.1.1"},
            {"id": "web", "kind": "internet", "name": "Provider"}]
    client.put("/api/lab", json={"rev": 1, "doc": {"devices": mine}})
    s = run(client)
    devices = {d["name"]: d for d in client.get("/api/lab").json()["doc"]["devices"]}
    assert devices.keys() == {"My core", "My firewall", "Provider", "Floor 1"} and (devices["My core"]["x"], devices["My core"]["y"]) == (5, 6)
    assert [x[2] for x in lines(s["tree"]["roots"])][:4] == ["Provider", "My firewall", "My core", "Floor 1"]


def test_without_a_community(client, office):  # noqa: F811
    s = run(client, "")
    assert s["error"] == "" and s["gear"] == 0 and not s["asked"] and office["asked"] == []
    # The router is known all the same, and the rest waits under Discover
    assert [x[2] for x in lines(s["tree"]["roots"])] == ["Internet", "Router 192.168.1.1"] and s["tree"]["unplaced"] == 3
    assert client.get("/api/lab").json()["doc"]["devices"][0]["addresses"] == ["192.168.10.1"]


def test_a_firewall_without_snmp_still_gets_its_place(client, office):  # noqa: F811
    office["firewall"] = False
    names = [x[:3] for x in lines(run(client)["tree"]["roots"])]
    assert names[:4] == [(0, None, "Internet"), (1, "1", "Router 192.168.1.1"), (2, "LAN", "Core"), (3, "g2", "Floor 1")]


def test_gateways_are_one_firewall(client, office, monkeypatch):  # noqa: F811
    """As after "Add all" without SNMP: every gateway had become a device of its own."""
    office["firewall"] = False
    def box(i, ip, **more):
        return {"id": i, "kind": "router", "name": ip, "ip": ip, **more}
    boxes = [box("a", "192.168.1.1", name="Firewall"), box("b", "192.168.10.1"), box("c", "192.168.20.1"), box("d", "192.168.30.1", notes="mine"), box("e", "192.168.40.120")]
    client.put("/api/lab", json={"rev": 1, "doc": {"devices": boxes}})
    through = {"on": False}

    async def ping(ip, timeout=1, count=1, hops=64):
        alive = ip in {*SNAPS, "192.168.10.1", "192.168.20.1", "192.168.30.1", "192.168.40.120", "192.168.40.1", "192.168.10.5"}
        own = ip in SNAPS or (ip.endswith(".1") and ip != "192.168.40.1")  # 192.168.40.1 is on another router, further on
        return 1.0 if alive and (hops > 1 or own or through["on"]) else None
    monkeypatch.setattr(probe, "ping", ping)
    s = run(client)
    devices = {d["name"]: d for d in client.get("/api/lab").json()["doc"]["devices"]}
    # What somebody wrote notes on stays, and so does a device that isn't the firewall
    assert devices.keys() == {"Firewall", "192.168.30.1", "192.168.40.120", "Core", "Floor 1", "Internet"}
    assert devices["Firewall"]["addresses"] == ["192.168.10.1", "192.168.20.1"]
    gateways = {x["cidr"]: x["gateway"] for x in s["subnets"]}
    assert gateways["192.168.20.0/24"] == "192.168.20.1" and gateways["192.168.40.0/24"] == "192.168.40.1"
    # A firewall that lets everything through: then the usual gateway addresses are its own
    through["on"] = True
    run(client)
    devices = {d["name"]: d for d in client.get("/api/lab").json()["doc"]["devices"]}
    assert devices["Firewall"]["addresses"] == ["192.168.10.1", "192.168.20.1", "192.168.40.1"] and "192.168.40.120" in devices


def vlan_trouble(client):  # noqa: F811
    v = client.get("/api/survey").json()["vlans"]
    assert v["compared"] == ["Firewall"] and v["switches"] == 2 and v["silent"] == []
    return [(f["text"], f["bad"]) for f in v["found"]]


def test_vlans_of_the_firewall_against_the_switches(client, office):  # noqa: F811
    run(client)
    assert vlan_trouble(client) == []
    snaps = office["snaps"]
    wall, core, floor = [snaps[f"192.168.1.{i}"] for i in (1, 2, 3)]

    def trouble():
        run(client)
        return vlan_trouble(client)
    # On the firewall alone
    wall["subnets"].append({"cidr": "192.168.40.0/24", "ip": "192.168.40.1", "vlan": 40, "tagged": True})
    assert trouble() == [("VLAN 40 is on Firewall, but on none of the 2 switches that were read", True)]
    wall["subnets"].pop()
    # The port the firewall is plugged into lacks it
    core["ports"][0] = port(1, [FW], 1, [10])
    assert trouble() == [("VLAN 20 (Wi-Fi) is on Firewall, but Core port g1, where Firewall is plugged in, doesn't carry it", True)]
    # Tagged on one side, untagged on the other
    core["ports"][0] = port(1, [FW], 20, [10])
    wall["subnets"][2]["tagged"] = True
    assert trouble() == [("Firewall sends VLAN 20 (Wi-Fi) tagged, but Core port g1 has it untagged", True)]
    core["ports"][0] = port(1, [FW], 1, [10, 20])
    # It gets lost between the switches: at one end, then at both
    link = {"mac": FLOOR, "name": "", "port": "g8"}
    core["ports"][1] = port(2, [FLOOR, PC, PHONE], 1, [10], link)
    assert trouble() == [("VLAN 20 (Wi-Fi) from Firewall doesn't reach Floor 1, where ports use it: Core port g2 doesn’t carry it", True)]
    floor["ports"][2] = port(8, [CORE, FW, CAM], 1, [10], {"mac": CORE, "name": "", "port": "g2"})
    assert trouble() == [("VLAN 20 (Wi-Fi) from Firewall doesn't reach Floor 1, where ports use it: Core port g2 and Floor 1 port g8 don’t carry it", True)]
    # Nobody uses it there: then it needn't get there
    floor["ports"][1] = port(6, [PHONE], 10)
    assert trouble() == []
    # On the switches alone: worth knowing, but it may be meant
    floor["vlans"][50] = "Lab"
    floor["ports"][1] = port(6, [PHONE], 50)
    assert trouble() == [("VLAN 50 (Lab) is on 1 port of Floor 1, but no firewall has an address in it: its devices can’t reach other networks", False)]


def test_switches_read_at_the_same_moment_still_get_their_cable(client, office, monkeypatch):  # noqa: F811
    store, waiting = switches._store, threading.Barrier(3, timeout=10)

    def together(*args):
        store(*args)
        waiting.wait()  # nobody's answer is known before all have been stored
    monkeypatch.setattr(switches, "_store", together)
    s = run(client)
    assert [x[2] for x in lines(s["tree"]["roots"])][:4] == ["Internet", "Firewall", "Core", "Floor 1"]
    assert len(client.get("/api/lab").json()["doc"]["links"]) == 3


def test_no_firewall_to_compare_with(client, office):  # noqa: F811
    office["firewall"] = False
    v = run(client)["vlans"]
    assert v == {"compared": [], "silent": [], "switches": 2, "found": []}


def test_compares_with_the_mapping_before(client, office):  # noqa: F811
    assert run(client)["history"] == []  # nothing to compare with yet
    first = run(client)["history"]
    assert len(first) == 1 and first[0]["changes"] == [] and first[0]["since"] < first[0]["at"]

    office["alive"] -= {"192.168.10.5"}
    office["alive"] |= {"192.168.1.77", "192.168.20.9"}
    snaps = office["snaps"]
    snaps["192.168.1.3"]["vlans"][50] = "Lab"
    snaps["192.168.1.3"]["ports"][1] = port(6, [PHONE], 50)
    last = run(client)["history"][0]
    told = {(c["kind"], c["text"], c.get("ip", "")) for c in last["changes"]}
    assert told == {("gone", "Unknown device", "192.168.10.5"), ("new", "Unknown device", "192.168.1.77"), ("new", "Unknown device", "192.168.20.9"),
                    ("network", "VLAN 50 is new on Floor 1", ""), ("network", "Floor 1 port g6: VLAN 50 (was VLAN 20)", "")}
    # A device that comes back isn't new, and a whole new subnet is one line
    office["alive"] |= {"192.168.10.5", "192.168.30.1", "192.168.30.7"}
    snaps["192.168.1.1"]["subnets"].append({"cidr": "192.168.30.0/24", "ip": "192.168.30.1", "vlan": 30})
    s = run(client)
    told = {(c["kind"], c["text"], c.get("ip", "")) for c in s["history"][0]["changes"]}
    assert told == {("back", "Unknown device", "192.168.10.5"), ("network", "New subnet: 192.168.30.0/24, with 1 device", ""), ("network", "VLAN 30 is new on Firewall", "")}
    assert len(s["history"]) == 3 and [h["at"] for h in s["history"]] == sorted((h["at"] for h in s["history"]), reverse=True)


def test_a_sleeping_device_is_not_gone(client, office, monkeypatch):  # noqa: F811
    run(client)
    office["alive"] -= {"192.168.10.5"}

    async def answers(ip):
        return ip == "192.168.10.5"
    monkeypatch.setattr(scanner, "answers", answers)
    assert run(client)["history"][0]["changes"] == []


def test_stopping_and_starting_twice(client, office, monkeypatch):  # noqa: F811
    async def slow(*_):
        await asyncio.sleep(30)
    monkeypatch.setattr(probe, "routers_on_the_way", slow)
    assert client.post("/api/survey", json={}).json()["running"]
    assert client.post("/api/survey", json={}).status_code == 409 and client.post("/api/scan", json={}).status_code == 409
    s = client.delete("/api/survey").json()
    assert not s["running"] and s["error"] == "Stopped" and not client.get("/api/scan").json()["running"]
    assert not check.running and db.switch_communities() == {}


def test_asks_what_a_device_is(monkeypatch):
    def answers(table):
        class Reader:
            def __init__(self, *_): pass
            async def __aenter__(self): return self
            async def __aexit__(self, *_): pass
            async def walk(self, root): return {k[len(root):]: v for k, v in table.items() if k[: len(root)] == root}
        monkeypatch.setattr(snmp, "Reader", Reader)
        return asyncio.run(survey.ask("192.168.1.9", "x", {"192.168.1.1"}))
    about = {survey.SYSTEM + (1, 0): b"Linux host", survey.SYSTEM + (5, 0): b"thing"}
    two = {switches.IP_MASK + (192, 168, i, 9): bytes([255, 255, 255, 0]) for i in (1, 2)} | {survey.IP_FORWARDING + (0,): 1}
    assert answers({}) is None and answers(about)["kind"] == ""
    assert answers(about | two)["kind"] == ""  # a server with Docker, say
    assert answers(about | two | {survey.SYSTEM + (1, 0): b"SonicWALL"})["kind"] == "router"
    # A firewall that has one address, or doesn't say that it forwards, is one all the same
    assert answers({survey.SYSTEM + (1, 0): b"SonicWALL TZ 470"})["kind"] == "router"
    assert answers(about | {switches.BASE_PORT + (i,): i for i in range(1, 9)})["kind"] == "switch"


def test_tells_whose_data_comes_in(client, office, monkeypatch):  # noqa: F811
    normal = survey.ask

    async def ask(ip, community, gateways):
        if ip == "192.168.1.3":
            return {"ip": ip, "kind": "", "name": "box", "about": "Some printer", "community": community, "same": ip, "own": []}
        return await normal(ip, community, gateways)
    monkeypatch.setattr(survey, "ask", ask)
    office["firewall"] = False
    s = run(client)
    rows = {r["ip"]: (r["ok"], r["text"]) for r in s["reading"]}
    assert rows["192.168.1.2"][0] and "VLANs" in rows["192.168.1.2"][1]
    assert rows["192.168.1.1"] == (False, "No answer over SNMP")
    assert not rows["192.168.1.3"][0] and "Some printer" in rows["192.168.1.3"][1]
    assert "secret" not in client.get("/api/survey").text


def test_what_the_user_told_about_the_build(client):  # noqa: F811
    from app import survey
    from app.models import Lab
    box = lambda i, kind, ip="", **more: {"id": i, "kind": kind, "name": ip or i, "ip": ip} | more  # noqa: E731
    lab = {"networks": [{"id": "v", "name": "Cameras", "vlan": 140, "color": "#112233", "source": "g", "port": "X2"}], "devices": [
        box("net", "internet"), box("fw", "router", uplinks=["net"]), box("g", "router", "192.168.40.1"),
        box("core", "switch", uplinks=["g"]), box("wifi", "switch", uplinks=["core"]), box("ap", "ap", uplinks=["wifi"])]}
    doc = Lab.model_validate(lab).model_dump()
    survey._combine(doc, "fw", {"192.168.40.1"})
    doc = Lab.model_validate(doc).model_dump()
    device = {d["id"]: d for d in doc["devices"]}
    assert "g" not in device and device["fw"]["addresses"] == ["192.168.40.1"]
    assert doc["networks"][0]["source"] == "fw" and device["core"]["uplinks"] == ["fw"]
    way, nodes = [], survey.tree(doc)["roots"]
    assert len(nodes) == 1
    while nodes:
        way.append(nodes[0]["id"])
        nodes = nodes[0]["children"]
    assert way == ["net", "fw", "core", "wifi", "ap"]
    for wrong in ({"networks": [lab["networks"][0] | {"source": "gone"}]}, {"devices": [box("a", "switch", uplinks=["a"])], "networks": []}):
        with pytest.raises(ValueError):
            Lab.model_validate(lab | wrong)


def test_connects_one_by_one(client, office, monkeypatch):  # noqa: F811
    async def ask(ip, community, gateways, *_):
        if community != "secret" or ip not in {*SNAPS, "192.168.1.9"}:
            return None
        kind = {"192.168.1.1": "router", "192.168.1.9": ""}.get(ip, "switch")
        return {"ip": ip, "kind": kind, "name": NAMES.get(ip, "box"), "about": "Some printer" if not kind else "", "community": community, "same": ip, "own": [s["ip"] for s in SNAPS.get(ip, {"subnets": []})["subnets"]]}

    async def there(ip):
        return ip != "192.168.1.77"
    monkeypatch.setattr(survey, "ask", ask)
    monkeypatch.setattr(scanner, "answers", there)

    def join(ip, community="secret"):
        r = client.post("/api/connect", json={"ip": ip, "community": community})
        return r.status_code, r.json()
    # What is wrong is told in so many words, and nothing is added
    assert join("8.8.8.8")[0] == join("core")[0] == 400
    assert "doesn't answer over SNMP" in join("192.168.1.2", "wrong")[1]["detail"]
    assert "Nothing answers at" in join("192.168.1.77")[1]["detail"] and "Some printer" in join("192.168.1.9")[1]["detail"]
    assert client.get("/api/lab").json()["doc"]["devices"] == [] and db.switch_communities() == {}

    # A box somebody had drawn becomes the real one, whatever it was taken for
    client.put("/api/lab", json={"rev": 1, "doc": {"devices": [{"id": "me", "kind": "other", "name": "My core", "ip": "192.168.1.99", "addresses": ["192.168.1.2"]}]}})
    # In any order: the firewall is first here, and gets its cable once the switch is read
    for ip in ("192.168.1.1", "192.168.1.3", "192.168.1.2"):
        code, row = join(ip)
        assert code == 200 and row["ok"] and row["ip"] == ip and "secret" not in str(row)
    doc = client.get("/api/lab").json()["doc"]
    device = {d["id"]: d for d in doc["devices"]}
    assert sorted(d["name"] for d in device.values()) == ["Firewall", "Floor 1", "Internet", "My core"]
    assert (device["me"]["kind"], device["me"]["ip"], device["me"]["addresses"]) == ("switch", "192.168.1.2", ["192.168.1.99"])
    ends = {tuple(sorted((device[k[e]["device"]]["name"], next(p["name"] for p in device[k[e]["device"]]["ports"] if p["id"] == k[e]["port"])) for e in "ab")) for k in doc["links"]}
    assert ends == {(("Firewall", "LAN"), ("My core", "g1")), (("Floor 1", "g8"), ("My core", "g2"))}
    assert {s["vlan"] for s in client.get("/api/survey").json()["subnets"]} >= {10, 20}
    # Once more: the VLANs that came later get their subnet, and nothing is there twice
    for _ in range(2):
        assert join("192.168.1.1")[0] == 200
    again = client.get("/api/lab").json()["doc"]
    assert (again["devices"], again["links"]) == (doc["devices"], doc["links"])
