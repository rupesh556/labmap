"""Compares the VLANs on the firewalls with those on the switches. It uses what was read last, and reads nothing itself."""

from . import survey, switches


def compare(doc: dict) -> dict:
    """What doesn't fit. `compared`: the firewalls that told their VLANs. `silent`: those that were read, but told none."""
    device = {d["id"]: d for d in doc["devices"] if not d["parent"]}
    snaps = {i: r["snap"] for i, r in list(switches.results.items()) if r["snap"] and i in device}
    number = {n["id"]: n["vlan"] for n in doc["networks"] if n["vlan"] is not None}
    label = {n["vlan"]: f"VLAN {n['vlan']}" + (f" ({n['name']})" if n["name"] != f"VLAN {n['vlan']}" else "") for n in doc["networks"] if n["vlan"] is not None}

    # What each device with addresses says: VLAN -> its interfaces there
    routed: dict[str, dict[int, list[dict]]] = {}
    for i, snap in snaps.items():
        for s in snap.get("subnets", []):
            if s["vlan"] is not None:
                routed.setdefault(i, {}).setdefault(s["vlan"], []).append(s)
    routers = [i for i in snaps if device[i]["kind"] == "router"]
    walls = [i for i in routers if i in routed]
    silent = [device[i]["name"] for i in routers if i not in routed]
    read = {i for i, snap in snaps.items() if snap["ports"] and i not in walls}
    found: list[dict] = []
    result = {"compared": [device[i]["name"] for i in walls], "silent": silent, "switches": len(read), "found": found}
    if not walls or not read:
        return result

    def tell(text: str, at: str, bad: bool = True) -> None:
        if not any(f["text"] == text for f in found):
            found.append({"text": text, "device": at, "bad": bad})

    def name(vlan: int) -> str:
        return label.get(vlan, f"VLAN {vlan}")

    def carries(p: dict, vlan: int) -> bool:
        return vlan == number.get(p["untagged"]) or any(vlan == number.get(t) for t in p["tagged"])

    port = {(d["id"], p["id"]): p for d in device.values() for p in d["ports"]}
    edge = survey.edge_of(doc)
    near: dict[str, list[tuple[dict, str, dict]]] = {i: [] for i in read}
    entry: dict[str, dict[tuple[str, str], dict]] = {i: {} for i in walls}  # the switch ports each firewall is plugged into
    elsewhere: set[str] = set()  # firewalls that are also plugged into a switch nobody could read
    between: set[tuple[str, str]] = set()
    for k in doc["links"]:
        for here, far in ((k["a"], k["b"]), (k["b"], k["a"])):
            a, b = here["device"], far["device"]
            if a in read and b in read:
                near[a].append((port[a, here["port"]], b, port[b, far["port"]]))
                between.add((a, here["port"]))
            elif a in entry and b in read:
                entry[a][b, far["port"]] = port[b, far["port"]]
            elif a in entry and b in device and device[b]["kind"] == "switch":
                elsewhere.add(a)
    for i in walls:
        for mac in survey.macs_of(device[i]):
            if mac in edge and edge[mac][0] in read:
                at, p = edge[mac]
                entry[i][at, p["id"]] = p
    entries = {e for ports in entry.values() for e in ports}

    # Where each VLAN ends: ports that are no cable to another switch or a firewall
    used: dict[int, dict[str, int]] = {}
    for i in read:
        for p in device[i]["ports"]:
            if p["ifindex"] is not None and (i, p["id"]) not in between | entries:
                for v in {number.get(n) for n in [p["untagged"], *p["tagged"]]} - {None}:
                    used.setdefault(v, {}).setdefault(i, 0)
                    used[v][i] += 1
    exists = {v for i in read for v in snaps[i]["vlans"]}

    for wall in walls:
        me = device[wall]["name"]
        for vlan, interfaces in sorted(routed[wall].items()):
            if vlan not in exists:
                tell(f"{name(vlan)} is on {me}, but on none of the {len(read)} switches that were read" if len(read) > 1 else
                     f"{name(vlan)} is on {me}, but not on {device[next(iter(read))]['name']}", wall)
                continue
            ports = entry[wall]
            if not ports or wall in elsewhere:
                continue  # nobody knows where it goes in
            into = {e: p for e, p in ports.items() if carries(p, vlan)}
            where = " and ".join(f"{device[i]['name']} port {p['name']}" for (i, _), p in ports.items())
            if not into:
                tell(f"{name(vlan)} is on {me}, but {where}, where {me} is plugged in, doesn't carry it", next(iter(ports))[0])
                continue
            if all(s.get("tagged") for s in interfaces) and not any(vlan == number.get(t) for p in into.values() for t in p["tagged"]):
                where = " and ".join(f"{device[i]['name']} port {p['name']}" for (i, _), p in into.items())
                tell(f"{me} sends {name(vlan)} tagged, but {where} has it untagged", next(iter(into))[0])
            # Follow the VLAN from switch to switch, then see which cable stops it short of where it is used
            reached = {i for i, _ in into}
            queue = list(reached)
            while queue:
                for p, far, q in near[queue.pop(0)]:
                    if far not in reached and carries(p, vlan) and carries(q, vlan):
                        reached.add(far)
                        queue.append(far)
            seen, queue = set(reached), [(i, None) for i in sorted(reached)]
            while queue:
                i, stopped = queue.pop(0)
                if stopped and i in used.get(vlan, {}):
                    a, p, b, q = stopped
                    lacking = " and ".join(f"{device[d]['name']} port {x['name']}" for d, x in ((a, p), (b, q)) if not carries(x, vlan))
                    both = not carries(p, vlan) and not carries(q, vlan)
                    tell(f"{name(vlan)} from {me} doesn't reach {device[i]['name']}, where ports use it: {lacking} {'don’t' if both else 'doesn’t'} carry it", b if carries(p, vlan) else a)
                for p, far, q in near[i]:
                    if far not in seen:
                        seen.add(far)
                        queue.append((far, stopped or (i, p, far, q)))

    # The other way round: no mistake when it is meant to be on its own
    known = {v for vlans in routed.values() for v in vlans}
    known |= {number.get(p["untagged"]) for ports in entry.values() for p in ports.values()}
    if not silent and not elsewhere and all(entry.values()):
        for vlan in sorted(used.keys() - known - {1}):
            on = used[vlan]
            count = sum(on.values())
            tell(f"{name(vlan)} is on {count} {'port' if count == 1 else 'ports'} of {', '.join(sorted(device[i]['name'] for i in on))}, but no firewall has an address in it: "
                 "its devices can’t reach other networks", next(iter(on)), False)

    for vlan in sorted({v for vlans in routed.values() for v in vlans}):
        says: dict[str, list[str]] = {}
        for i, vlans in routed.items():
            for s in vlans.get(vlan, []):
                says.setdefault(s["cidr"], []).append(i)
        if len(says) > 1 and len({i for ids in says.values() for i in ids}) > 1:
            tell(f"{name(vlan)} is " + ", but ".join(f"{cidr} on {' and '.join(device[i]['name'] for i in ids)}" for cidr, ids in says.items()), next(iter(says.values()))[0])
    found.sort(key=lambda f: not f["bad"])
    return result
