"""Works out the cables between switches from what they report: LLDP neighbours, or else the MAC addresses on each port."""

import secrets

# device, ifindex, device, ifindex, and whether it is part of a LAG
Cable = tuple[str, int, str, int, bool]


def find(snaps: dict[str, dict]) -> list[Cable]:
    cables: dict[frozenset, Cable] = {}
    ports = {d: {p["ifindex"]: p for p in s["ports"]} for d, s in snaps.items()}
    owner = {mac: d for d, s in snaps.items() for mac in s["macs"]}

    def add(a: str, pa: int, b: str, pb: int) -> None:
        lag = ports[a][pa]["group"] != pa and ports[b][pb]["group"] != pb
        cables.setdefault(frozenset([(a, pa), (b, pb)]), (a, pa, b, pb, lag))

    # LLDP names both ends
    told = {(d, i): owner.get(p["neighbour"]["mac"]) for d in snaps for i, p in ports[d].items() if p["neighbour"]}
    for (a, pa), b in told.items():
        if b is None or b == a:
            continue
        label = ports[a][pa]["neighbour"]["port"].lower()
        ends = [i for i, p in ports[b].items() if label in p["labels"]] or [i for (d, i), peer in told.items() if d == b and peer == a]
        if len(ends) == 1:
            add(a, pa, b, ends[0])

    # Without LLDP: where each switch sees the others. A LAG counts as one port here.
    behind: dict[str, dict[int, set[str]]] = {}
    for d in snaps:
        behind[d] = {}
        for p in snaps[d]["ports"]:
            behind[d].setdefault(p["group"], set()).update(p["seen"])
    towards: dict[tuple[str, str], int] = {}
    for a in snaps:
        for b in snaps:
            at = [g for g, macs in behind[a].items() if macs & set(snaps[b]["macs"])]
            if a != b and len(at) == 1:
                towards[a, b] = at[0]
    # A switch rarely sees one that is nearer to this computer. But what that one sees on its other ports comes from there.
    for (a, b), port in list(towards.items()):
        if (b, a) not in towards:
            beyond = set().union(*(macs for g, macs in behind[a].items() if g != port))
            at = [g for g, macs in behind[b].items() if macs & beyond]
            if len(at) == 1:
                towards[b, a] = at[0]
    used = {(d, i) for c in cables.values() for d, i in (c[:2], c[2:4])} | told.keys()
    for (a, b), pa in towards.items():
        pb = towards.get((b, a))
        if a > b or pb is None:
            continue
        between = any(towards.get((a, c)) == pa and towards.get((b, c)) == pb for c in snaps if c not in (a, b))
        # Which cable of a LAG goes where, only LLDP can tell
        if not between and pa in ports[a] and pb in ports[b] and not {(a, pa), (b, pb)} & used:
            add(a, pa, b, pb)
    # Two cables on one port: the picture isn't clear yet, so neither is drawn
    ends = [e for c in cables.values() for e in (c[:2], c[2:4])]
    return [c for c in cables.values() if ends.count(c[:2]) == ends.count(c[2:4]) == 1]


def _plan(doc: dict, found: list[Cable]):
    """For each cable found that isn't drawn yet: its ends, and the cables that are drawn on them."""
    ids = {(d["id"], p.get("ifindex")): p["id"] for d in doc["devices"] for p in d["ports"]}
    for a, pa, b, pb, lag in found:
        if (a, pa) in ids and (b, pb) in ids:
            ends = {(a, ids[a, pa]), (b, ids[b, pb])}
            there = [k for k in doc["links"] if ends & _ends(k)]
            if not any(_ends(k) == ends for k in there):
                yield sorted(ends), there, lag


def _ends(link: dict) -> set[tuple[str, str]]:
    return {(link[e]["device"], link[e]["port"]) for e in "ab"}


def draw(doc: dict, found: list[Cable]) -> dict:
    """Adds the cables found. Those drawn by the user stay; those drawn from an earlier report make way."""
    for ends, there, lag in list(_plan(doc, found)):
        if all(k["auto"] for k in there):
            doc["links"] = [k for k in doc["links"] if k not in there]
            a, b = [{"device": d, "port": p} for d, p in ends]
            doc["links"].append({"id": secrets.token_hex(8), "a": a, "b": b, "label": "", "lacp": lag, "auto": True})
    return doc


def conflicts(doc: dict, found: list[Cable]) -> list[str]:
    """Cables the switches report, but the user has drawn something else there."""
    device = {d["id"]: d for d in doc["devices"]}

    def name(end: tuple[str, str]) -> str:
        d = device[end[0]]
        return f"{d['name']} port {next(p['name'] for p in d['ports'] if p['id'] == end[1])}"
    return [f"{name(a)} is connected to {name(b)}, but the diagram shows another cable there"
            for (a, b), there, _ in _plan(doc, found) if any(not k.get("auto") for k in there)]
