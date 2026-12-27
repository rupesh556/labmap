"""Finds hosts in private IPv4 ranges with ping, TCP connects and ARP. Needs no root and no nmap."""

import asyncio
import ipaddress
import logging
import socket
from pathlib import Path

from . import db, identify, probe

MAX_ADDRESSES = 1024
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
state: dict = {"running": False, "cidr": "", "done": 0, "total": 0, "found": 0, "error": ""}
_task: asyncio.Task | None = None


def parse_ranges(text: str) -> tuple[str, list[str]]:
    """One or more ranges, separated by commas or spaces: how to show them, and every address in them."""
    nets = []
    for part in text.replace(",", " ").split():
        try:
            net = ipaddress.IPv4Network(part, strict=False)
        except ValueError:
            raise ValueError(f"{part} is not a range such as 192.168.1.0/24") from None
        if not net.is_private:
            raise ValueError("Only private ranges can be scanned (10.x, 172.16-31.x, 192.168.x)")
        nets.append(net)
    if not nets:
        raise ValueError("Enter a range such as 192.168.1.0/24")
    if sum(n.num_addresses for n in nets) > MAX_ADDRESSES:
        raise ValueError(f"That is too much for one scan: {MAX_ADDRESSES} addresses is the most")
    return ", ".join(map(str, nets)), list(dict.fromkeys(str(ip) for n in nets for ip in n.hosts()))


def suggested_range() -> str:
    """The /24 this machine is in. Connecting a UDP socket only picks a route; it sends nothing."""
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
        try:
            s.connect(("10.255.255.255", 1))
            ip = s.getsockname()[0]
        except OSError:
            return ""
    return str(ipaddress.IPv4Network(f"{ip}/24", strict=False))


async def networks() -> list[dict]:
    """Ranges worth scanning: this machine's own, and those of the routers between it and the internet."""
    own = suggested_range()
    found = [{"cidr": own, "router": ""}] if own else []
    for router in await probe.routers_on_the_way():
        cidr = str(ipaddress.IPv4Network(f"{router}/24", strict=False))
        known = next((n for n in found if n["cidr"] == cidr), None)
        # Providers run their own networks on 10.x and 172.x; past the first such router it's not the home any more
        if not known and not router.startswith("192.168."):
            break
        if known:
            known["router"] = known["router"] or router
        else:
            found.append({"cidr": cidr, "router": router})
    return found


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
    if 53 in ports and ports & {80, 443}:
        return "router"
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


async def _scan(ips: list[str]) -> None:
    hosts, connections = asyncio.Semaphore(64), asyncio.Semaphore(200)
    silent: list[str] = []
    routers = set(await probe.routers_on_the_way())

    async def is_open(ip: str, port: int) -> int | None:
        async with connections:
            return port if await probe.tcp(ip, port) is not None else None

    async def record(ip: str) -> None:
        ports = {p for p in await asyncio.gather(*(is_open(ip, p) for p in SERVICES)) if p}
        mac = arp_table().get(ip, "")
        await asyncio.to_thread(db.upsert_discovered, {
            "ip": ip,
            "mac": mac,
            "maker": identify.maker(mac),
            "hostname": await identify.hostname(ip),
            "services": [{"name": SERVICES[p], "port": p} for p in sorted(ports)],
            "kind": guess_kind(ports, mac, ip in routers),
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


def start(cidr: str) -> None:
    global _task
    shown, ips = parse_ranges(cidr)
    if state["running"]:
        raise RuntimeError("A scan is already running")
    state.update(running=True, cidr=shown, done=0, total=len(ips), found=0, error="")
    _task = asyncio.create_task(_scan(ips))


async def stop() -> None:
    if _task and not _task.done():
        _task.cancel()
        await asyncio.gather(_task, return_exceptions=True)
        # cancelled before its first step, the task never reaches its own cleanup
        state["running"] = False
