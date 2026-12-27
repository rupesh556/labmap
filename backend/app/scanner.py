"""Finds hosts in private IPv4 ranges with ping, TCP connects and ARP. Needs no root and no nmap."""

import asyncio
import ipaddress
import logging
import time
from pathlib import Path

from . import db, identify, probe, subnets

MAX_ADDRESSES = 4096
MAX_WHOLE = 16384  # when LabMap finds the subnets itself
SERVICES = {
    21: "FTP", 22: "SSH", 23: "Telnet", 53: "DNS", 80: "HTTP", 139: "NetBIOS", 443: "HTTPS", 445: "SMB",
    554: "RTSP", 631: "IPP", 1883: "MQTT", 2049: "NFS", 3000: "Web (3000)", 3306: "MySQL", 3389: "RDP",
    5000: "Web (5000)", 5001: "Web (5001)", 5432: "PostgreSQL", 6379: "Redis", 8000: "Web (8000)",
    8006: "Proxmox VE", 8080: "Web (8080)", 8096: "Jellyfin", 8123: "Home Assistant", 8443: "Web (8443)",
    9000: "Web (9000)", 9090: "Web (9090)", 9100: "Printer", 9443: "Web (9443)", 32400: "Plex",
}
# Tried on hosts that don't answer ping (Windows blocks it by default)
KNOCK = [22, 80, 443, 445, 3389]
# The kernel needs up to 8 s to notice that a neighbour it remembers is gone
ARP_SETTLE = 9

log = logging.getLogger("uvicorn.error")
state: dict = {"running": False, "cidr": "", "done": 0, "total": 0, "found": 0, "error": "", "whole": False, "searching": False}
_task: asyncio.Task | None = None


def parse_ranges(text: str) -> tuple[str, list[str]]:
    """One or more ranges, separated by commas or spaces: how to show them, and every address in them."""
    nets = []
    for part in text.replace(",", " ").split():
        try:
            net = ipaddress.IPv4Network(part, strict=False)
        except ValueError:
            raise ValueError(f"{part} is not a range such as 192.168.1.0/24") from None
        if net.overlaps(ipaddress.IPv4Network("0.0.0.0/8")):
            raise ValueError(f"{part} is no real network. Leave the field empty to let LabMap find your subnets")
        if not net.is_private:
            raise ValueError("Only private ranges can be scanned (10.x, 172.16-31.x, 192.168.x)")
        nets.append(net)
    if not nets:
        raise ValueError("Enter a range such as 192.168.1.0/24")
    if sum(n.num_addresses for n in nets) > MAX_ADDRESSES:
        raise ValueError(f"That is too much for one scan: {MAX_ADDRESSES} addresses is the most")
    return ", ".join(map(str, nets)), list(dict.fromkeys(str(ip) for n in nets for ip in n.hosts()))


def looks_like_gateway(ip: str) -> bool:
    """The first or last address, where nearly everybody puts the router."""
    return ip.endswith((".1", ".254"))


def guess_kind(ports: set[int], mac: str = "", is_router: bool = False) -> str:
    if is_router:
        return "router"
    if 8006 in ports:
        return "server"
    if ports & {631, 9100} and 22 not in ports:
        return "printer"
    if 554 in ports:
        return "camera"
    if 5000 in ports and 5001 in ports:
        return "nas"
    if 3389 in ports:
        return "pc"
    if 22 in ports:
        return "server"
    if not ports and identify.is_private_mac(mac):
        return "phone"
    return "other"


def arp_table(text: str | None = None) -> dict[str, str]:
    if text is None:
        try:
            text = Path("/proc/net/arp").read_text()
        except OSError:
            return {}
    rows = [line.split() for line in text.splitlines()[1:]]
    return {r[0]: r[3].lower() for r in rows if len(r) >= 6 and int(r[2], 16) & 2 and r[3] != "00:00:00:00:00:00"}


async def answers(ip: str) -> bool:
    """Is something there?"""
    return any(a is not None for a in await asyncio.gather(probe.ping(ip, 2, 2), *(probe.tcp(ip, p) for p in KNOCK)))


async def _whole() -> None:
    """Finds the subnets, then the devices in each."""
    began = time.time()
    try:
        state["searching"] = True
        found = await subnets.find()
        _, doc = await asyncio.to_thread(db.load_lab)
        known = {d["ip"] for d in doc["devices"] if d["ip"]} | arp_table().keys() | subnets.arp().keys()
        plan: dict[str, None] = {}
        reached = []
        for s in found:
            ips = subnets.addresses(s, known)
            if len(plan) + len(ips) <= MAX_WHOLE:
                plan |= dict.fromkeys(ips)
                reached.append(s)
        state.update(searching=False, cidr=", ".join(s["cidr"] for s in found), total=len(plan))
        # The subnets show up right away, the devices one by one
        await asyncio.to_thread(subnets.keep, [s | {"scanned": None} for s in found], 0, True)
    except asyncio.CancelledError:
        state.update(running=False, searching=False, error="Scan stopped")
        raise
    except Exception:
        log.exception("Looking for subnets failed")
        state.update(running=False, searching=False, error="Looking for subnets failed; see the server log")
        return
    if not found:
        state.update(running=False, error="No subnet found. Enter a range such as 192.168.1.0/24")
        return
    await _scan(list(plan))
    if not state["error"]:
        await asyncio.to_thread(subnets.keep, reached + [s for s in found if s not in reached], began, True)


async def _part(ips: list[str], nets: list[str]) -> None:
    began = time.time()
    await _scan(ips)
    if not state["error"]:
        entered = [{"cidr": n, "gateway": "", "name": "", "vlan": None, "how": "You scanned it", "sure": True} for n in nets]
        await asyncio.to_thread(subnets.keep, entered, began, False)


async def _scan(ips: list[str]) -> None:
    hosts, connections = asyncio.Semaphore(128), asyncio.Semaphore(200)
    silent: list[str] = []
    routers = set(await probe.routers_on_the_way()) | {s["gateway"] for s in await asyncio.to_thread(subnets.stored)} - {""}
    told = subnets.arp()

    async def is_open(ip: str, port: int) -> int | None:
        async with connections:
            return port if await probe.tcp(ip, port) is not None else None

    async def record(ip: str) -> None:
        ports = {p for p in await asyncio.gather(*(is_open(ip, p) for p in SERVICES)) if p}
        mac = arp_table().get(ip) or told.get(ip, "")
        await asyncio.to_thread(db.upsert_discovered, {
            "ip": ip,
            "mac": mac,
            "maker": identify.maker(mac),
            "hostname": await identify.hostname(ip),
            "services": [{"name": SERVICES[p], "port": p} for p in sorted(ports)],
            "kind": guess_kind(ports, mac, ip in routers or (looks_like_gateway(ip) and 53 in ports)),
        })
        state["found"] += 1

    async def one(ip: str) -> None:
        async with hosts:
            # Two patient pings: a sleeping phone often misses the first
            answers = await asyncio.gather(probe.ping(ip, 2, 2), *(is_open(ip, p) for p in KNOCK))
            if any(a is not None for a in answers):
                await record(ip)
            else:
                silent.append(ip)
        state["done"] += 1

    try:
        async with asyncio.TaskGroup() as group:
            for ip in ips:
                group.create_task(one(ip))
        # A device that blocks everything still has to answer ARP
        if arp_table().keys() & set(silent):
            await asyncio.sleep(ARP_SETTLE)
            neighbours = arp_table()
            await asyncio.gather(*(record(ip) for ip in silent if ip in neighbours))
    except asyncio.CancelledError:
        state["error"] = "Scan stopped"
        raise
    except Exception:
        log.exception("Scan failed")
        state["error"] = "The scan failed; see the server log"
    finally:
        state["running"] = False


def start(cidr: str = "") -> None:
    """Scans these ranges, or the whole network when there are none."""
    global _task
    whole = not cidr.strip()
    shown, ips = ("", []) if whole else parse_ranges(cidr)
    if state["running"]:
        raise RuntimeError("A scan is already running")
    state.update(running=True, cidr=shown, done=0, total=len(ips), found=0, error="", whole=whole, searching=whole)
    _task = asyncio.create_task(_whole() if whole else _part(ips, shown.split(", ")))


async def stop() -> None:
    if _task and not _task.done():
        _task.cancel()
        await asyncio.gather(_task, return_exceptions=True)
        # cancelled before its first step, the task never reaches its own cleanup
        state.update(running=False, searching=False)
