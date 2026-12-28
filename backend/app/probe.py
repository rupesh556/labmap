"""Low-level reachability probes shared by the status checker and the scanner."""

import asyncio
import ipaddress
import re
import socket
import time

import httpx


async def ping(ip: str, timeout: int = 1, count: int = 1, hops: int = 64) -> float | None:
    """Round-trip time in ms, or None when none of `count` pings is answered. It gets no further than `hops` routers."""
    proc = await asyncio.create_subprocess_exec(
        "ping", "-n", "-c", str(count), "-W", str(timeout), "-t", str(hops), ip,
        stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL,
    )
    try:
        out, _ = await asyncio.wait_for(proc.communicate(), timeout + count + 1)
    except BaseException as e:
        if proc.returncode is None:
            proc.kill()
            await proc.wait()
        if isinstance(e, asyncio.TimeoutError):
            return None
        raise
    if proc.returncode != 0:
        return None
    match = re.search(rb"time[=<]([\d.]+)", out)
    return float(match[1]) if match else 0.0


async def routers_on_the_way(hops: int = 4) -> list[str]:
    """The private addresses of the first routers towards the internet, nearest first (a tiny traceroute)."""

    async def hop(ttl: int) -> str:
        proc = await asyncio.create_subprocess_exec(
            "ping", "-n", "-c", "1", "-W", "1", "-t", str(ttl), "1.1.1.1",
            stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL,
        )
        out, _ = await proc.communicate()
        match = re.search(rb"From ([\d.]+)", out)
        return match[1].decode() if match else ""

    found = await asyncio.gather(*(hop(ttl) for ttl in range(1, hops + 1)))
    return [ip for ip in dict.fromkeys(found) if ip and ipaddress.ip_address(ip).is_private]


async def tcp(ip: str, port: int, timeout: float = 1, hops: int = 64) -> float | None:
    """How long it takes to connect in ms, or None. It gets no further than `hops` routers."""
    start = time.perf_counter()
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.setblocking(False)
        s.setsockopt(socket.IPPROTO_IP, socket.IP_TTL, hops)
        try:
            await asyncio.wait_for(asyncio.get_running_loop().sock_connect(s, (ip, port)), timeout)
        except (OSError, asyncio.TimeoutError):
            return None
    return (time.perf_counter() - start) * 1000


async def http(ip: str, port: int, tls: bool) -> float | None:
    """Up when the server answers with anything below 500."""
    start = time.perf_counter()
    try:
        # Homelab services mostly have self-signed certificates; this only asks "is it up", so don't verify.
        async with httpx.AsyncClient(verify=False, timeout=5, trust_env=False) as client:
            async with client.stream("GET", f"{'https' if tls else 'http'}://{ip}:{port}/") as r:
                if r.status_code >= 500:
                    return None
    except (httpx.HTTPError, OSError):
        return None
    return (time.perf_counter() - start) * 1000
