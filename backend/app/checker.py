"""Checks every device that has a check configured and keeps the latest result in memory."""

import asyncio
import logging
import os
import time

from . import db, probe

INTERVAL = max(5, int(os.environ.get("LABMAP_CHECK_INTERVAL", "60")))
log = logging.getLogger("uvicorn.error")

statuses: dict[str, dict] = {}


async def _check(target: tuple) -> float | None:
    ip, method, port = target
    if method == "ping":
        return await probe.ping(ip, 2)
    if method == "tcp":
        return await probe.tcp(ip, port, 3)
    return await probe.http(ip, port, method == "https")


def targets(lab: dict) -> dict[str, tuple]:
    found = {}
    for d in lab["devices"]:
        method = d["check"]["method"]
        port = d["check"]["port"] or {"http": 80, "https": 443}.get(method)
        if d["ip"] and method != "none" and (method == "ping" or port):
            found[d["id"]] = (d["ip"], method, port)
    return found


async def check_due(now: float) -> None:
    """Checks what is new, changed or older than INTERVAL, and forgets devices without a check."""
    _, lab = await asyncio.to_thread(db.load_lab)
    wanted = targets(lab)
    for gone in statuses.keys() - wanted.keys():
        del statuses[gone]
    due = [
        (i, t) for i, t in wanted.items()
        if i not in statuses or statuses[i]["target"] != t or now - statuses[i]["checked"] >= INTERVAL
    ]
    limit = asyncio.Semaphore(30)

    async def one(device_id: str, target: tuple) -> None:
        async with limit:
            ms = await _check(target)
        old = statuses.get(device_id)
        up = ms is not None
        same = old and old["target"] == target and old["up"] == up
        statuses[device_id] = {
            "target": target,
            "up": up,
            "ms": round(ms, 1) if up else None,
            "checked": time.time(),
            "since": old["since"] if same else time.time(),
        }

    for result in await asyncio.gather(*(one(*d) for d in due), return_exceptions=True):
        if isinstance(result, Exception):
            log.error("Status check failed: %r", result)


async def run() -> None:
    while True:
        try:
            await check_due(time.time())
        except Exception:
            log.exception("Status check round failed")
        await asyncio.sleep(2)
