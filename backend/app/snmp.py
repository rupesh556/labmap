"""A small SNMP v2c reader. It can only ask (GETBULK), never set, so it can't change a switch."""

import asyncio
import secrets

Oid = tuple[int, ...]
Value = int | bytes | None

GETBULK, RESPONSE = 0xA5, 0xA2
TOO_BIG = 1


class SnmpError(Exception):
    pass


def _tlv(tag: int, body: bytes) -> bytes:
    n = len(body)
    size = bytes([n]) if n < 128 else (lambda b: bytes([0x80 | len(b)]) + b)(n.to_bytes((n.bit_length() + 7) // 8, "big"))
    return bytes([tag]) + size + body


def _int(v: int) -> bytes:
    return _tlv(2, v.to_bytes(v.bit_length() // 8 + 1, "big", signed=True))


def _oid(oid: Oid) -> bytes:
    body = bytearray()
    for part in (oid[0] * 40 + oid[1], *oid[2:]):
        chunk = [part & 0x7F]
        while part := part >> 7:
            chunk.append(0x80 | part & 0x7F)
        body += bytes(reversed(chunk))
    return _tlv(6, bytes(body))


def _read(data: bytes, at: int) -> tuple[int, bytes, int]:
    """The tag and body of the element at `at`, and where the next one starts."""
    tag, size = data[at], data[at + 1]
    at += 2
    if size & 0x80:
        more = size & 0x7F
        size = int.from_bytes(data[at : at + more], "big")
        at += more
    if at + size > len(data):
        raise ValueError("cut off")
    return tag, data[at : at + size], at + size


def _items(data: bytes) -> list[tuple[int, bytes]]:
    found, at = [], 0
    while at < len(data):
        tag, body, at = _read(data, at)
        found.append((tag, body))
    return found


def _parse_oid(body: bytes) -> Oid:
    parts, n = [], 0
    for byte in body:
        n = n << 7 | byte & 0x7F
        if not byte & 0x80:
            parts.append(n)
            n = 0
    first = min(parts[0] // 40, 2)
    return (first, parts[0] - first * 40, *parts[1:])


def _value(tag: int, body: bytes) -> Value:
    if tag == 2:
        return int.from_bytes(body, "big", signed=True)
    if tag in (0x41, 0x42, 0x43, 0x46):  # Counter32, Gauge32, TimeTicks, Counter64
        return int.from_bytes(body, "big")
    return body if tag in (4, 0x40) else None  # text, IP address


def request(community: str, request_id: int, oid: Oid, count: int) -> bytes:
    bindings = _tlv(0x30, _tlv(0x30, _oid(oid) + _tlv(5, b"")))
    pdu = _tlv(GETBULK, _int(request_id) + _int(0) + _int(count) + bindings)
    return _tlv(0x30, _int(1) + _tlv(4, community.encode()) + pdu)


def parse_response(data: bytes) -> tuple[int, int, list[tuple[Oid, int, Value]]]:
    """The request id, the error status and the answers as (oid, tag, value)."""
    _, _, (tag, pdu) = _items(_read(data, 0)[1])
    if tag != RESPONSE:
        raise ValueError("not a response")
    (_, rid), (_, status), _, (_, bindings) = _items(pdu)
    rows = []
    for _, binding in _items(bindings):
        (_, name), (kind, body) = _items(binding)
        rows.append((_parse_oid(name), kind, _value(kind, body)))
    return int.from_bytes(rid, "big", signed=True), int.from_bytes(status, "big"), rows


class _Inbox(asyncio.DatagramProtocol):
    def __init__(self):
        self.queue: asyncio.Queue[bytes | OSError] = asyncio.Queue()

    def datagram_received(self, data, addr):
        self.queue.put_nowait(data)

    def error_received(self, exc):
        self.queue.put_nowait(exc)


class Reader:
    """`async with Reader(ip, community) as r: await r.walk(oid)`"""

    def __init__(self, ip: str, community: str, port: int = 161, timeout: float = 2, tries: int = 3):
        self.address, self.community, self.timeout, self.tries = (ip, port), community, timeout, tries
        self.count = 20

    async def __aenter__(self):
        loop = asyncio.get_running_loop()
        # Connected, so only this host's answers get through
        self.transport, self.inbox = await loop.create_datagram_endpoint(_Inbox, remote_addr=self.address)
        return self

    async def __aexit__(self, *_):
        self.transport.close()

    async def _answer(self, request_id: int) -> tuple[int, list]:
        while True:
            data = await self.inbox.queue.get()
            if isinstance(data, OSError):
                raise SnmpError("The switch refuses SNMP. Turn SNMP on there.")
            try:
                rid, status, rows = parse_response(data)
            except (ValueError, IndexError):
                continue
            if rid == request_id:  # anything else is a late answer to an earlier try
                return status, rows

    async def _bulk(self, oid: Oid) -> list:
        failures = 0
        while failures < self.tries:
            rid = secrets.randbelow(2**31 - 1) + 1
            self.transport.sendto(request(self.community, rid, oid, self.count))
            try:
                status, rows = await asyncio.wait_for(self._answer(rid), self.timeout)
            except asyncio.TimeoutError:
                failures += 1
                self.count = max(1, self.count // 2)  # old switches may drop an answer that gets too long
                continue
            if status == TOO_BIG and self.count > 1:
                self.count //= 2
                continue
            if status:
                raise SnmpError(f"The switch answered with SNMP error {status}")
            return rows
        raise SnmpError("No answer. Check that SNMP is on, the community is right and this computer may ask.")

    async def walk(self, root: Oid) -> dict[Oid, Value]:
        """Everything below `root`, keyed by the part of the OID after it. Empty when the switch doesn't have it."""
        found: dict[Oid, Value] = {}
        at = root
        while True:
            rows = await self._bulk(at)
            if not rows:
                return found
            for oid, tag, value in rows:
                if oid[: len(root)] != root or tag in (0x80, 0x81, 0x82):  # past the end
                    return found
                # Some firewalls and switches don't sort their answers. That is fine, as long as something new comes
                if oid[len(root) :] in found:
                    return found
                found[oid[len(root) :]] = value
                at = oid
