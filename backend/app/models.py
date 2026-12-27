"""The lab document: networks (VLANs), devices with ports, and links between ports."""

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


class Port(Strict):
    id: Id
    name: Annotated[str, Field(min_length=1, max_length=20)]
    type: Literal["rj45", "sfp", "wifi"] = "rj45"
    speed: Literal[100, 1000, 2500, 5000, 10000, 25000, 40000, 100000] = 1000
    untagged: Id | None = None
    tagged: list[Id] = []


class Check(Strict):
    method: Literal["none", "ping", "tcp", "http", "https"] = "none"
    port: Annotated[int, Field(ge=1, le=65535)] | None = None


class Service(Strict):
    name: Short
    port: Annotated[int, Field(ge=1, le=65535)]


class Device(Strict):
    id: Id
    kind: Kind
    name: Name
    ip: Annotated[str, AfterValidator(_ip)] = ""
    mac: Annotated[str, AfterValidator(_mac)] = ""
    model: Short = ""
    os: Short = ""
    url: Annotated[Short, AfterValidator(_url)] = ""
    notes: Annotated[str, Field(max_length=10000)] = ""
    parent: Id | None = None
    x: Annotated[float, Field(allow_inf_nan=False)] = 0
    y: Annotated[float, Field(allow_inf_nan=False)] = 0
    ports: Annotated[list[Port], Field(max_length=128)] = []
    services: Annotated[list[Service], Field(max_length=100)] = []
    check: Check = Check()


class End(Strict):
    device: Id
    port: Id


class Link(Strict):
    id: Id
    a: End
    b: End
    label: Short = ""


def _unique(ids: list[str], what: str) -> None:
    if len(ids) != len(set(ids)):
        raise ValueError(f"duplicate {what} id")


class Lab(Strict):
    networks: Annotated[list[Network], Field(max_length=500)] = []
    devices: Annotated[list[Device], Field(max_length=2000)] = []
    links: Annotated[list[Link], Field(max_length=5000)] = []

    @model_validator(mode="after")
    def references_hold(self):
        _unique([n.id for n in self.networks], "network")
        _unique([d.id for d in self.devices], "device")
        _unique([k.id for k in self.links], "link")
        networks = {n.id for n in self.networks}
        devices = {d.id: d for d in self.devices}
        ports = {}
        for d in self.devices:
            _unique([p.id for p in d.ports], f"port on {d.name}")
            for p in d.ports:
                ports[d.id, p.id] = p
                if not networks.issuperset([*p.tagged, *([p.untagged] if p.untagged else [])]):
                    raise ValueError(f"{d.name} port {p.name} uses a network that does not exist")
            seen, up = {d.id}, d.parent
            while up:
                if up not in devices:
                    raise ValueError(f"{d.name} runs on a device that does not exist")
                if up in seen:
                    raise ValueError(f"{d.name} runs on itself")
                seen.add(up)
                up = devices[up].parent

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
