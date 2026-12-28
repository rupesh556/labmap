import asyncio
import copy
import time

import pytest
from fastapi.testclient import TestClient

from app import auth, checker, db, identify, probe, scanner, subnets, switches
from app.main import app

NET = {"id": "n1", "name": "LAN", "vlan": 10, "subnet": "192.168.1.0/24", "color": "#58a6ff"}


def device(id, **extra):
    ports = [{"id": "p1", "name": "1", "untagged": "n1"}, {"id": "p2", "name": "2"}, {"id": "w", "name": "wifi", "type": "wifi"}]
    return {"id": id, "kind": "switch", "name": id, "ports": ports, **extra}


def link(id, a, b):
    return {"id": id, "a": dict(zip(("device", "port"), a)), "b": dict(zip(("device", "port"), b))}


LAB = {"networks": [NET], "devices": [device("a"), device("b"), device("c")], "links": [link("l1", ("a", "p1"), ("b", "p1"))]}


@pytest.fixture
def anon(tmp_path, monkeypatch):
    monkeypatch.setattr(db, "DB_PATH", tmp_path / "t.db")
    auth._failures.clear()
    checker.statuses.clear()
    with TestClient(app) as c:
        yield c


@pytest.fixture
def client(anon):
    assert anon.post("/api/setup", json={"password": "correct horse"}).status_code == 200
    return anon


def test_everything_needs_a_login(anon):
    for method, path in [("GET", "/api/lab"), ("PUT", "/api/lab"), ("GET", "/api/status"), ("GET", "/api/scan"), 
                         ("POST", "/api/scan"), ("DELETE", "/api/scan"), ("GET", "/api/discovered"),
                         ("PATCH", "/api/discovered/1")]:
        assert anon.request(method, path, json={}).status_code == 401, path


def test_setup_works_once_and_login_logout(client):
    assert client.post("/api/setup", json={"password": "another one"}).status_code == 409
    client.post("/api/logout")
    assert client.get("/api/lab").status_code == 401
    assert client.post("/api/login", json={"password": "another one"}).status_code == 401
    assert client.post("/api/login", json={"password": "correct horse"}).status_code == 200
    assert client.get("/api/lab").status_code == 200


def test_login_is_rate_limited(client):
    for _ in range(auth.MAX_FAILURES):
        assert client.post("/api/login", json={"password": "x"}).status_code == 401
    assert client.post("/api/login", json={"password": "correct horse"}).status_code == 429


def test_save_and_conflict(client):
    rev = client.get("/api/lab").json()["rev"]
    r = client.put("/api/lab", json={"rev": rev, "doc": LAB})
    assert r.status_code == 200, r.text
    assert client.put("/api/lab", json={"rev": rev, "doc": LAB}).status_code == 409
    got = client.get("/api/lab").json()
    assert got["rev"] == r.json()["rev"] and len(got["doc"]["devices"]) == 3


def _set(path, value):
    def change(lab):
        *keys, last = path
        for k in keys:
            lab = lab[k]
        lab[last] = value
    return change


@pytest.mark.parametrize("change", [
    _set(["devices", 0, "url"], "javascript:alert(1)"),
    _set(["devices", 0, "ip"], "-c 5"),
    _set(["devices", 0, "parent"], "nope"),
    _set(["devices", 2, "parent"], "c"),
    _set(["networks"], []),
    lambda lab: lab["links"].append(link("l2", ("a", "p1"), ("c", "p1"))),
    lambda lab: lab["links"].append(link("l2", ("a", "w"), ("c", "p1"))),
    lambda lab: lab["links"].append(link("l2", ("a", "p2"), ("a", "p1"))),
    lambda lab: lab["links"].append(link("l2", ("a", "zz"), ("c", "p1"))),
], ids=["js-url", "ip", "no-parent", "own-parent", "missing-network", "two-cables", "wifi-to-wire", "self", "no-port"])
def test_bad_labs_are_refused(client, change):
    lab = copy.deepcopy(LAB)
    change(lab)
    assert client.put("/api/lab", json={"rev": 1, "doc": lab}).status_code == 422


def test_own_device_types(client):
    lab = copy.deepcopy(LAB) | {"types": [{"id": "bio", "name": "Biometric machine", "kind": "iot"}]}
    lab["devices"][0]["type"] = "bio"
    assert client.put("/api/lab", json={"rev": 1, "doc": lab}).status_code == 200
    doc = client.get("/api/lab").json()["doc"]
    assert doc["types"] == lab["types"] and [d["type"] for d in doc["devices"]] == ["bio", None, None]
    assert client.put("/api/lab", json={"rev": 2, "doc": lab | {"types": []}}).status_code == 422


def test_wifi_port_takes_many_links(client):
    lab = copy.deepcopy(LAB)
    lab["links"] += [link("l2", ("a", "w"), ("b", "w")), link("l3", ("a", "w"), ("c", "w"))]
    assert client.put("/api/lab", json={"rev": 1, "doc": lab}).status_code == 200


def test_checker_reports_up_and_down():
    async def go():
        server = await asyncio.start_server(lambda r, w: w.close(), "127.0.0.1", 0)
        port = server.sockets[0].getsockname()[1]
        up = await checker.check(("127.0.0.1", "tcp", port))
        server.close()
        await server.wait_closed()
        return up, await checker.check(("127.0.0.1", "tcp", port)), await checker.check(("127.0.0.1", "ping", None))
    up, down, ping = asyncio.run(go())
    assert up is not None and down is None and ping is not None


def test_status_follows_the_lab(client):
    lab = copy.deepcopy(LAB)
    lab["devices"][0] |= {"ip": "127.0.0.1", "check": {"method": "ping"}}
    client.put("/api/lab", json={"rev": 1, "doc": lab})
    end = time.time() + 10
    while time.time() < end and "a" not in client.get("/api/status").json():
        time.sleep(0.1)
    assert client.get("/api/status").json()["a"]["up"] is True


@pytest.mark.parametrize("cidr", ["8.8.8.0/24", "10.0.0.0/16", "nonsense", "::1/128", ",", "10.0.0.0/20, 10.1.0.0/24", "0.0.0.0", "0.0.0.0/24"])
def test_scan_ranges_refused(client, cidr):
    assert client.post("/api/scan", json={"cidr": cidr}).status_code == 400


def test_scan_finds_this_machine(client):
    assert client.post("/api/scan", json={"cidr": "127.0.0.1/32"}).status_code == 200
    end = time.time() + 20
    while time.time() < end and client.get("/api/scan").json()["running"]:
        time.sleep(0.1)
    hosts = client.get("/api/discovered").json()
    assert [h["ip"] for h in hosts] == ["127.0.0.1"]
    assert client.patch(f"/api/discovered/{hosts[0]['id']}", json={"hidden": True}).status_code == 200
    assert client.get("/api/discovered").json()[0]["hidden"] is True


def test_scan_can_be_stopped(client):
    client.post("/api/scan", json={"cidr": "127.0.0.0/24"})
    assert client.delete("/api/scan").json()["running"] is False


def test_rescan_keeps_one_row_per_host(client):
    host = {"ip": "10.0.0.5", "mac": "", "maker": "", "hostname": "nas", "services": [], "kind": "nas"}
    db.upsert_discovered(host)
    db.upsert_discovered({**host, "mac": "aa:bb:cc:dd:ee:ff"})
    db.upsert_discovered({**host, "mac": "aa:bb:cc:dd:ee:ff", "ip": "10.0.0.9", "hostname": ""})
    [row] = client.get("/api/discovered").json()
    assert (row["ip"], row["hostname"]) == ("10.0.0.9", "nas")


def test_arp_table():
    text = "IP HW Flags MAC Mask Dev\n10.0.0.1 0x1 0x2 AA:BB:CC:DD:EE:FF * eth0\n10.0.0.2 0x1 0x0 00:00:00:00:00:00 * eth0\n"
    assert scanner.arp_table(text) == {"10.0.0.1": "aa:bb:cc:dd:ee:ff"}


def test_several_ranges():
    shown, ips = scanner.parse_ranges("192.168.1.7/30, 10.0.0.1/32 192.168.1.4/30")
    assert shown == "192.168.1.4/30, 10.0.0.1/32, 192.168.1.4/30"
    assert ips == ["192.168.1.5", "192.168.1.6", "10.0.0.1"]


ROUTES = """Iface\tDestination\tGateway\tFlags\tRefCnt\tUse\tMetric\tMask\tMTU\tWindow\tIRTT
eth0\t00000000\t0102A8C0\t0003\t0\t0\t0\t00000000\t0\t0\t0
eth0\t0002A8C0\t00000000\t0001\t0\t0\t0\t00FEFFFF\t0\t0\t0
eth0\t0032A8C0\tFE02A8C0\t0003\t0\t0\t0\t00FFFFFF\t0\t0\t0
docker0\t000011AC\t00000000\t0001\t0\t0\t0\t0000FFFF\t0\t0\t0
"""


def test_routes():
    text = ROUTES  # little-endian: 00FEFFFF is 255.255.254.0
    assert [(str(n), g) for _, n, g in subnets.routes(text)] == [("192.168.2.0/23", ""), ("192.168.50.0/24", "192.168.2.254")]
    assert subnets.default_router(text) == "192.168.2.1"


@pytest.fixture
def pretend_network(monkeypatch):
    """This server in 192.168.2.0/23, a firewall with two VLANs, a router at 10.9.0.1 of the provider, and one forgotten subnet."""
    alive = {"192.168.2.1", "192.168.2.7", "192.168.77.1", "192.168.20.9", "192.168.50.254", "192.168.90.10"}

    async def ping(ip, *_):
        return 1.0 if ip in alive else None

    async def routers():
        return ["192.168.2.1", "192.168.0.1", "10.9.0.1", "192.168.88.1"]

    async def no_port(*_):
        return None

    async def name(ip):
        return ""
    real = (subnets.routes, subnets.default_router)
    monkeypatch.setattr(probe, "ping", ping)
    monkeypatch.setattr(probe, "tcp", no_port)
    monkeypatch.setattr(probe, "routers_on_the_way", routers)
    monkeypatch.setattr(identify, "hostname", name)
    monkeypatch.setattr(scanner, "arp_table", lambda: {})
    monkeypatch.setattr(subnets, "routes", lambda: real[0](ROUTES))
    monkeypatch.setattr(subnets, "default_router", lambda: real[1](ROUTES))
    snap = {"vlans": {}, "macs": [], "arp": {"192.168.20.9": "aa:bb:cc:00:00:09"},
            "subnets": [{"cidr": "192.168.20.0/25", "ip": "192.168.20.1", "vlan": None}, {"cidr": "192.168.2.0/23", "ip": "192.168.2.1", "vlan": 1}],
            "ports": [{"untagged": 20, "tagged": [], "seen": ["aa:bb:cc:00:00:09"]}]}
    monkeypatch.setattr(switches, "results", {"a": {"snap": snap}})
    return alive


def _scan(client, **body):
    assert client.post("/api/scan", json=body).status_code == 200
    end = time.time() + 20
    while time.time() < end and client.get("/api/scan").json()["running"]:
        time.sleep(0.05)
    time.sleep(0.1)
    return client.get("/api/scan").json()


def test_finds_the_subnets_by_itself(client, pretend_network):
    lab = copy.deepcopy(LAB)
    lab["networks"][0]["subnet"] = ""
    lab["devices"][0] |= {"kind": "router", "name": "Firewall"}
    lab["devices"][1]["ip"] = "192.168.60.5"
    client.put("/api/lab", json={"rev": 1, "doc": lab})
    state = _scan(client)
    assert state["error"] == "" and state["whole"]
    found = {s["cidr"]: (s["gateway"], s["vlan"], s["sure"]) for s in state["subnets"]}
    assert found == {
        "192.168.0.0/24": ("192.168.0.1", None, False),
        "192.168.2.0/23": ("192.168.2.1", 1, True),
        "192.168.20.0/25": ("192.168.20.1", 20, True),  # the VLAN of the port its device is plugged into
        "192.168.50.0/24": ("192.168.50.254", None, True),  # answers at the last address
        "192.168.60.0/24": ("", None, False),
        "192.168.77.0/24": ("192.168.77.1", None, False),
        "192.168.90.0/24": ("", None, False),  # its router is silent, but a device in it answers
    }
    assert all(s["scanned"] for s in state["subnets"])
    hosts = {h["ip"]: h for h in client.get("/api/discovered").json()}
    assert hosts.keys() == pretend_network and hosts["192.168.20.9"]["mac"] == "aa:bb:cc:00:00:09"
    assert hosts["192.168.2.1"]["kind"] == hosts["192.168.77.1"]["kind"] == "router"
    # One range again: the others keep their time
    before = {s["cidr"]: s["scanned"] for s in state["subnets"]}
    after = {s["cidr"]: s["scanned"] for s in _scan(client, cidr="192.168.77.0/24, 192.168.99.0/28")["subnets"]}
    assert after.keys() - before.keys() == {"192.168.99.0/28"} and [c for c in before if after[c] != before[c]] == ["192.168.77.0/24"]


def test_a_firewall_that_answers_for_everybody(client, pretend_network, monkeypatch):
    async def always(*_):
        return 1.0
    monkeypatch.setattr(probe, "ping", always)
    assert asyncio.run(subnets._try_everywhere([])) == {}


def test_finds_networks_in_172_and_10(client, pretend_network, monkeypatch):
    # The Wi-Fi's own gateway, a VLAN with a silent gateway, two in 10.x, and what belongs to the provider
    first = {"172.16.8.1", "10.40.0.1", "10.40.77.254"}
    behind = {"172.16.30.20"}
    provider = {"172.16.99.1", "10.200.0.1", "172.20.0.1"}
    tried = []

    async def ping(ip, timeout=1, count=1, hops=64):
        tried.append(ip)
        return 1.0 if ip in first or (ip in behind and hops > 1) or (ip in provider and hops > 2) else None
    monkeypatch.setattr(probe, "ping", ping)
    monkeypatch.setattr(subnets, "_inside_this_server", lambda: [subnets.IPv4Network("172.17.0.0/16")])
    assert asyncio.run(subnets._try_everywhere([])).keys() == first | behind
    assert not any(ip.startswith("172.17.") for ip in tried)


def test_large_subnets_are_scanned_where_something_is(monkeypatch):
    monkeypatch.setattr(subnets, "_own_ip", lambda net: "")  # the computer that runs the tests may be in 10.0.x.x itself
    big = {"cidr": "10.0.0.0/16", "gateway": "10.0.0.1"}
    ips = subnets.addresses(big, {"10.0.7.9", "192.168.1.1"})
    assert len(ips) == 508 and "10.0.0.5" in ips and "10.0.7.200" in ips
    assert len(subnets.addresses({"cidr": "10.0.0.0/22", "gateway": ""}, set())) == 1022


def test_host_that_only_answers_arp_is_found(client, monkeypatch):
    async def silent(*_):
        return None
    monkeypatch.setattr(probe, "ping", silent)
    monkeypatch.setattr(probe, "tcp", silent)
    monkeypatch.setattr(scanner, "ARP_SETTLE", 0)
    monkeypatch.setattr(scanner, "arp_table", lambda: {"127.0.0.5": "b2:00:00:00:00:01"})
    client.post("/api/scan", json={"cidr": "127.0.0.4/30"})
    end = time.time() + 15
    while time.time() < end and client.get("/api/scan").json()["running"]:
        time.sleep(0.1)
    [host] = client.get("/api/discovered").json()
    assert (host["ip"], host["kind"], host["maker"]) == ("127.0.0.5", "phone", "Private (random) MAC")


def test_name_answers():
    question = b"\x011\x07in-addr\x04arpa\0" + b"\0\x0c\0\x01"
    header = b"\0\x01\x84\0\0\x01\0\x01\0\0\0\0"
    answer = b"\xc0\x0c\0\x0c\0\x01\0\0\0\x0a\0\x0b\x03nas\x05local\0"
    assert identify.parse_ptr(header + question + answer) == "nas.local"
    with pytest.raises(ValueError):  # a pointer to itself must not loop
        identify.parse_ptr(header + b"\xc0\x0c" + b"\0" * 20)
    names = b"WORKGROUP      \0\x84\0" + b"DESKTOP-1      \0\x04\0"
    assert identify.parse_netbios(b"\0" * 56 + b"\x02" + names) == "DESKTOP-1"


def test_old_database_gets_the_new_column(tmp_path, monkeypatch):
    monkeypatch.setattr(db, "DB_PATH", tmp_path / "old.db")
    with db.connect() as con:
        con.executescript(db.SCHEMA)
        con.execute("INSERT INTO discovered (ip, last_seen) VALUES ('10.0.0.1', 1)")
    db.init()
    db.init()
    assert db.list_discovered()[0]["maker"] == ""


def test_a_lab_that_still_has_floors(client):
    lab = copy.deepcopy(LAB) | {"floors": [{"id": "f0", "name": "Ground floor", "plan": None, "ratio": 1.5}]}
    lab["devices"][0] |= {"floor": "f0", "fx": 0.2, "fy": 0.9}
    rev = client.get("/api/lab").json()["rev"]
    assert client.put("/api/lab", json={"rev": rev, "doc": lab}).status_code == 200
    doc = client.get("/api/lab").json()["doc"]
    assert "floors" not in doc and "floor" not in doc["devices"][0] and len(doc["devices"]) == 3
    # The browser leaves out the floors, but not what each device had
    del lab["floors"]
    assert client.put("/api/lab", json={"rev": rev + 1, "doc": lab}).status_code == 200
