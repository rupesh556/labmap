"""Who is this host? Its name over DNS, mDNS or NetBIOS, and the maker of its network card."""

import asyncio
import csv
import socket
import struct
from functools import lru_cache
from pathlib import Path

OUI_FILES = [Path("/usr/share/ieee-data/oui.csv")]  # Debian/Ubuntu package ieee-data


@lru_cache(maxsize=1)
def _makers() -> dict[str, str]:
    for path in OUI_FILES:
        try:
            with path.open(encoding="utf-8", errors="replace", newline="") as f:
                return {row[1].upper(): row[2].strip() for row in csv.reader(f) if len(row) > 2}
        except OSError:
            continue
    return {}


def is_private_mac(mac: str) -> bool:
    """Phones and laptops make up a random MAC per Wi-Fi network; those have this bit set."""
    return bool(mac) and bool(int(mac[:2], 16) & 2)


def maker(mac: str) -> str:
    if not mac:
        return ""
    if is_private_mac(mac):
        return "Private (random) MAC"
    return _makers().get(mac[:8].replace(":", "").upper(), "")


def _ask(ip: str, port: int, query: bytes) -> bytes:
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
        s.settimeout(1)
        s.connect((ip, port))  # only this host's answers get through
        s.send(query)
        return s.recv(4096)


def _read_name(data: bytes, at: int) -> tuple[str, int]:
    """A DNS name and the offset after it. Compression pointers may only go backwards, so it ends."""
    labels, end, limit = [], None, at
    while True:
        size = data[at]
        if size == 0:
            return ".".join(labels), end or at + 1
        if size >= 0xC0:
            target = struct.unpack_from("!H", data, at)[0] & 0x3FFF
            end = end or at + 2
            if target >= limit:
                raise ValueError("bad pointer")
            at = limit = target
            continue
        labels.append(data[at + 1 : at + 1 + size].decode("utf-8", "replace"))
        at += 1 + size


def parse_ptr(data: bytes) -> str:
    questions, answers = struct.unpack_from("!HH", data, 4)
    at = 12
    for _ in range(questions):
        at = _read_name(data, at)[1] + 4
    for _ in range(answers):
        at = _read_name(data, at)[1]
        kind, _, _, size = struct.unpack_from("!HHIH", data, at)
        if kind == 12:
            return _read_name(data, at + 10)[0]
        at += 10 + size
    return ""


def parse_netbios(data: bytes) -> str:
    for i in range(data[56]):
        name, suffix, flags = struct.unpack_from("!15sBH", data, 57 + i * 18)
        if suffix == 0 and not flags & 0x8000:  # the computer's own name, not its workgroup
            return name.decode("ascii", "replace").strip(" \0")
    return ""


def _dns(ip: str) -> str:
    return socket.gethostbyaddr(ip)[0]


def _mdns(ip: str) -> str:
    labels = [*reversed(ip.split(".")), "in-addr", "arpa"]
    name = b"".join(bytes([len(x)]) + x.encode() for x in labels) + b"\0"
    return parse_ptr(_ask(ip, 5353, struct.pack("!6H", 1, 0, 1, 0, 0, 0) + name + struct.pack("!HH", 12, 1)))


def _netbios(ip: str) -> str:
    query = struct.pack("!6H", 1, 0, 1, 0, 0, 0) + b"\x20CK" + b"A" * 30 + b"\0" + struct.pack("!HH", 0x21, 1)
    return parse_netbios(_ask(ip, 137, query))


async def hostname(ip: str) -> str:
    async def attempt(how) -> str:
        try:
            return await asyncio.wait_for(asyncio.to_thread(how, ip), 3)
        except (OSError, asyncio.TimeoutError, ValueError, IndexError, struct.error):
            return ""

    names = await asyncio.gather(*map(attempt, (_dns, _mdns, _netbios)))
    # "_gateway" is systemd's stand-in, not a name anybody gave the device
    return next((n[:200] for n in names if n and n != "_gateway"), "")
