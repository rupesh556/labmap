"""The lab document: networks (VLANs), devices with ports, links between ports, and racks."""

import ipaddress
import re
from typing import Annotated, Literal

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, model_validator

Kind = Literal[
    "internet", "router", "switch", "ap", "server", "nas", "vm", "container",
    "pc", "phone", "printer", "camera", "iot", "ups", "other",
]


def _ip(v: str) -> str:
    return str(ipaddress.IPv4Address(v)) if v else v


def _subnet(v: str) -> str:
    return str(ipaddress.IPv4Network(v, strict=False)) if v else v


def _mac(v: str) -> str:
    if v and not re.fullmatch(r"([0-9a-fA-F]{2}:){5}[0-9a-fA-F]{2}", v):
        raise ValueError("not a MAC address")
    return v.lower()


def _url(v: str) -> str:
    # Shown as a link: anything but http(s), such as javascript:, must not get in.
    if v and not re.match(r"https?://", v, re.IGNORECASE):
        raise ValueError("a link must start with http:// or https://")
    return v


Id = Annotated[str, Field(pattern=r"^[A-Za-z0-9_-]{1,64}$")]
Name = Annotated[str, Field(min_length=1, max_length=100)]
Short = Annotated[str, Field(max_length=200)]


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Network(Strict):
    id: Id
    name: Name
    vlan: Annotated[int, Field(ge=1, le=4094)] | None = None
    subnet: Annotated[str, AfterValidator(_subnet)] = ""
    color: Annotated[str, Field(pattern=r"^#[0-9a-fA-F]{6}$")]
    # The device it comes from and its port there, as the user told
    source: Id | None = None
    port: Annotated[str, Field(max_length=60)] = ""


class Port(Strict):
    id: Id
    name: Annotated[str, Field(min_length=1, max_length=20)]
    type: Literal["rj45", "sfp", "wifi"] = "rj45"
    speed: Literal[100, 1000, 2500, 5000, 10000, 25000, 40000, 100000] = 1000
    mode: Literal["access", "trunk"] = "access"
    uplink: bool = False
    untagged: Id | None = None
    tagged: list[Id] = []
    ifindex: int | None = None  # the real switch's number for this port, once it was read over SNMP

    @model_validator(mode="before")
    @classmethod
    def mode_of_older_labs(cls, v):
        # Labs saved before ports had a mode: tagged VLANs made a port a trunk
        if isinstance(v, dict) and "mode" not in v and v.get("tagged"):
            return {**v, "mode": "trunk"}
        return v

    @model_validator(mode="after")
    def access_has_no_tags(self):
        if self.mode == "access" and self.tagged:
            raise ValueError(f"access port {self.name} can't have tagged VLANs")
        return self


class Check(Strict):
    method: Literal["none", "ping", "tcp", "http", "https"] = "none"
    port: Annotated[int, Field(ge=1, le=65535)] | None = None


class Service(Strict):
    name: Short
    port: Annotated[int, Field(ge=1, le=65535)]


class OwnType(Strict):
    """A device type the user made. It has the icon of `kind`, and LabMap treats its devices as that."""
    id: Id
    name: Annotated[str, Field(min_length=1, max_length=40)]
    kind: Kind


class Device(Strict):
    id: Id
    kind: Kind
    type: Id | None = None  # one of the user's own types
    name: Name
    ip: Annotated[str, AfterValidator(_ip)] = ""
    # Its other addresses: a firewall is the gateway of every VLAN it serves
    addresses: Annotated[list[Annotated[str, AfterValidator(_ip)]], Field(max_length=500)] = []
    mac: Annotated[str, AfterValidator(_mac)] = ""
    model: Short = ""
    os: Short = ""
    url: Annotated[Short, AfterValidator(_url)] = ""
    notes: Annotated[str, Field(max_length=10000)] = ""
    # What it is plugged into, as the user told; a cable that is known says more
    uplinks: Annotated[list[Id], Field(max_length=8)] = []
    parent: Id | None = None
    x: Annotated[float, Field(allow_inf_nan=False)] = 0
    y: Annotated[float, Field(allow_inf_nan=False)] = 0
    ports: Annotated[list[Port], Field(max_length=512)] = []
    services: Annotated[list[Service], Field(max_length=100)] = []
    check: Check = Check()
    # Where it is mounted: u is the lowest unit it takes, counted from the bottom of the rack
    rack: Id | None = None
    u: Annotated[int, Field(ge=1, le=60)] = 1
    height: Annotated[int, Field(ge=1, le=20)] = 1
    # Where it stands in the building: the floor, and the place on its map from the left and the top (0 to 1)
    floor: Id | None = None
    fx: Annotated[float, Field(ge=0, le=1)] = 0.5
    fy: Annotated[float, Field(ge=0, le=1)] = 0.5


class End(Strict):
    device: Id
    port: Id


class Link(Strict):
    id: Id
    a: End
    b: End
    label: Short = ""
    lacp: bool = False  # bonded with the other lacp cables between the same two devices
    auto: bool = False  # drawn from what the switches report, and moved when they report something else


class Rack(Strict):
    id: Id
    name: Name
    units: Annotated[int, Field(ge=1, le=60)] = 12


class Floor(Strict):
    """A floor of the building. The first in the list is the lowest one."""
    id: Id
    name: Name
    plan: Id | None = None  # the picture of its map, kept beside the lab
    ratio: Annotated[float, Field(ge=0.25, le=4)] = 1.6  # width by depth


class Pair(Strict):
    """Two devices of which one works and the other takes over when it fails, such as firewalls in high availability."""
    id: Id
    primary: Id  # the one that normally works
    standby: Id
    ip: Annotated[str, AfterValidator(_ip)] = ""  # the address they share, which moves to whichever works


def _unique(ids: list[str], what: str) -> None:
    if len(ids) != len(set(ids)):
        raise ValueError(f"duplicate {what} id")


class Lab(Strict):
    networks: Annotated[list[Network], Field(max_length=500)] = []
    devices: Annotated[list[Device], Field(max_length=2000)] = []
    links: Annotated[list[Link], Field(max_length=5000)] = []
    racks: Annotated[list[Rack], Field(max_length=100)] = []
    pairs: Annotated[list[Pair], Field(max_length=100)] = []
    types: Annotated[list[OwnType], Field(max_length=100)] = []
    floors: Annotated[list[Floor], Field(max_length=60)] = []

    @model_validator(mode="after")
    def references_hold(self):
        _unique([n.id for n in self.networks], "network")
        _unique([d.id for d in self.devices], "device")
        _unique([k.id for k in self.links], "link")
        _unique([r.id for r in self.racks], "rack")
        _unique([p.id for p in self.pairs], "pair")
        _unique([t.id for t in self.types], "type")
        if not {t.id for t in self.types} >= {d.type for d in self.devices if d.type}:
            raise ValueError("a device has a type that does not exist")
        _unique([f.id for f in self.floors], "floor")
        if not {f.id for f in self.floors} >= {d.floor for d in self.devices if d.floor}:
            raise ValueError("a device is on a floor that does not exist")
        networks = {n.id for n in self.networks}
        devices = {d.id: d for d in self.devices}
        if not devices.keys() >= {n.source for n in self.networks if n.source}:
            raise ValueError("a VLAN comes from a device that does not exist")
        ports = {}
        for d in self.devices:
            _unique([p.id for p in d.ports], f"port on {d.name}")
            for p in d.ports:
                ports[d.id, p.id] = p
                if not networks.issuperset([*p.tagged, *([p.untagged] if p.untagged else [])]):
                    raise ValueError(f"{d.name} port {p.name} uses a network that does not exist")
            if not devices.keys() >= set(d.uplinks) or d.id in d.uplinks:
                raise ValueError(f"{d.name} is plugged into a device that does not exist, or into itself")
            seen, up = {d.id}, d.parent
            while up:
                if up not in devices:
                    raise ValueError(f"{d.name} runs on a device that does not exist")
                if up in seen:
                    raise ValueError(f"{d.name} runs on itself")
                seen.add(up)
                up = devices[up].parent

        paired = [i for p in self.pairs for i in (p.primary, p.standby)]
        if not devices.keys() >= set(paired):
            raise ValueError("a failover pair has a device that does not exist")
        if len(paired) != len(set(paired)):
            raise ValueError("a device can only be in one failover pair, once")

        racks = {r.id: r for r in self.racks}
        slots = set()
        for d in self.devices:
            if not d.rack:
                continue
            if d.rack not in racks:
                raise ValueError(f"{d.name} is in a rack that does not exist")
            if d.parent:
                raise ValueError(f"{d.name} runs inside another device and can't be in a rack")
            if d.u + d.height - 1 > racks[d.rack].units:
                raise ValueError(f"{d.name} does not fit in rack {racks[d.rack].name}")
            for u in range(d.u, d.u + d.height):
                if (d.rack, u) in slots:
                    raise ValueError(f"two devices share unit {u} of rack {racks[d.rack].name}")
                slots.add((d.rack, u))

        used = set()
        for link in self.links:
            ends = [(e.device, e.port) for e in (link.a, link.b)]
            if any(e not in ports for e in ends):
                raise ValueError("a link ends on a port that does not exist")
            if link.a.device == link.b.device:
                raise ValueError("a link connects a device to itself")
            if any(devices[e[0]].parent for e in ends):
                raise ValueError("a link ends on a device that runs inside another one")
            if len({ports[e].type == "wifi" for e in ends}) != 1:
                raise ValueError("a Wi-Fi port can only connect to a Wi-Fi port")
            for e in ends:
                if ports[e].type != "wifi" and e in used:
                    raise ValueError(f"{devices[e[0]].name} port {ports[e].name} has two cables")
                used.add(e)
        return self
