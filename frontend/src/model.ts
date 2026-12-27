// The lab document and its rules. The server enforces the same ones in backend/app/models.py.

export type Kind =
  | 'internet' | 'router' | 'switch' | 'ap' | 'server' | 'nas' | 'vm' | 'container'
  | 'pc' | 'phone' | 'printer' | 'camera' | 'iot' | 'ups' | 'other'
export type PortType = 'rj45' | 'sfp' | 'wifi'
export type PortMode = 'access' | 'trunk'
export type CheckMethod = 'none' | 'ping' | 'tcp' | 'http' | 'https'

export interface Network { id: string; name: string; vlan: number | null; subnet: string; color: string
  /** The device it comes from and its port there, as the user told. */
  source: string | null; port: string }
export interface Port { id: string; name: string; type: PortType; speed: number; mode: PortMode; uplink: boolean; untagged: string | null; tagged: string[]
  /** The real switch's number for this port, once it was read over SNMP. */
  ifindex: number | null }
export interface Service { name: string; port: number }
export interface Device {
  id: string; kind: Kind
  /** One of the user's own types. `kind` is then the one that type works like. */
  type: string | null
  name: string; ip: string
  /** Its other addresses, such as the gateway of each VLAN on a firewall. */
  addresses: string[]
  mac: string; model: string; os: string; url: string; notes: string
  /** What it is plugged into, where the user told so and no cable is known. */
  uplinks: string[]
  parent: string | null; x: number; y: number; ports: Port[]; services: Service[]
  check: { method: CheckMethod; port: number | null }
  /** Where it is mounted: u is the lowest unit it takes, counted from the bottom. */
  rack: string | null; u: number; height: number
  /** Where it stands in the building: the floor, and the place on its map from the left and the top (0 to 1). */
  floor: string | null; fx: number; fy: number
}
/** A floor of the building, the lowest one first. `plan` is the picture of its map, `ratio` its width by its depth. */
export interface Floor { id: string; name: string; plan: string | null; ratio: number }
export interface Rack { id: string; name: string; units: number }
export interface End { device: string; port: string }
export interface Link { id: string; a: End; b: End; label: string; lacp: boolean
  /** Drawn from what the switches report. */
  auto: boolean }
/** Two devices of which the standby takes over when the primary fails. They share the address `ip`. */
export interface Pair { id: string; primary: string; standby: string; ip: string }
/** A device type the user made: a name, and the built-in type it looks and works like. */
export interface OwnType { id: string; name: string; kind: Kind }
export interface Lab { networks: Network[]; devices: Device[]; links: Link[]; racks: Rack[]; pairs: Pair[]; types: OwnType[]; floors: Floor[] }

export const KINDS: Record<Kind, { label: string; ports: string[]; wifi?: boolean }> = {
  internet: { label: 'Internet', ports: ['wan'] },
  router: { label: 'Router / firewall', ports: ['wan', 'lan1', 'lan2', 'lan3', 'lan4'] },
  switch: { label: 'Switch', ports: ['1', '2', '3', '4', '5', '6', '7', '8'] },
  ap: { label: 'Access point', ports: ['eth0'], wifi: true },
  server: { label: 'Server', ports: ['eth0'] },
  nas: { label: 'NAS', ports: ['eth0'] },
  pc: { label: 'Computer', ports: ['eth0'], wifi: true },
  phone: { label: 'Phone / tablet', ports: [], wifi: true },
  printer: { label: 'Printer', ports: ['eth0'], wifi: true },
  camera: { label: 'Camera', ports: ['eth0'], wifi: true },
  iot: { label: 'Smart device', ports: [], wifi: true },
  ups: { label: 'UPS', ports: ['mgmt'] },
  other: { label: 'Other device', ports: ['eth0'], wifi: true },
  vm: { label: 'Virtual machine', ports: ['eth0'] },
  container: { label: 'Container', ports: ['eth0'] },
}
export const KIND_LIST = Object.keys(KINDS) as Kind[]
export const SPEEDS = [100, 1000, 2500, 5000, 10000, 25000, 40000, 100000]
export const speedLabel = (s: number) => (s < 1000 ? `${s}M` : `${s / 1000}G`)
export const NETWORK_COLORS = ['#58a6ff', '#f0883e', '#56c271', '#c58af9', '#f2cc4b', '#ef6b73', '#3fc6cf', '#e889c0']

/** Works over plain http on a LAN too, where crypto.randomUUID doesn't exist. */
export function uid(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, '0')).join('')
}

export function newPort(name: string, type: PortType = 'rj45'): Port {
  return { id: uid(), name, type, speed: 1000, mode: 'access', uplink: false, untagged: null, tagged: [], ifindex: null }
}

export function newDevice(kind: Kind, over: Partial<Device> = {}): Device {
  const t = KINDS[kind]
  return {
    id: uid(), kind, type: null, name: t.label, ip: '', addresses: [], uplinks: [], mac: '', model: '', os: '', url: '', notes: '', parent: null, x: 0, y: 0,
    ports: [...t.ports.map((n) => newPort(n)), ...(t.wifi ? [newPort('wifi', 'wifi')] : [])],
    services: [], check: { method: 'none', port: null }, rack: null, u: 1, height: 1, floor: null, fx: 0.5, fy: 0.5, ...over,
  }
}

/** Fills in what labs and backups from older versions don't have. */
export function normalize(doc: Lab): Lab {
  return {
    networks: doc.networks.map((n) => ({ ...n, source: n.source ?? null, port: n.port ?? '' })),
    racks: doc.racks ?? [],
    pairs: doc.pairs ?? [],
    types: doc.types ?? [],
    floors: doc.floors ?? [],
    devices: doc.devices.map((d) => ({
      ...d, type: d.type ?? null, addresses: d.addresses ?? [], uplinks: d.uplinks ?? [], rack: d.rack ?? null, u: d.u ?? 1, height: d.height ?? 1, floor: d.floor ?? null, fx: d.fx ?? 0.5, fy: d.fy ?? 0.5,
      ports: d.ports.map((p) => ({ ...p, uplink: p.uplink ?? false, ifindex: p.ifindex ?? null, mode: p.mode ?? (p.tagged.length ? 'trunk' : 'access') })),
    })),
    links: doc.links.map((l) => ({ ...l, lacp: l.lacp ?? false, auto: l.auto ?? false })),
  }
}

export const netLabel = (n: Network) => (n.vlan === null ? n.name : `${n.vlan} · ${n.name}`)

export function addNetwork(lab: Lab, name: string, vlan: number | null): Network {
  const color = NETWORK_COLORS.find((c) => !lab.networks.some((n) => n.color === c)) ?? NETWORK_COLORS[lab.networks.length % NETWORK_COLORS.length]
  const n: Network = { id: uid(), name, vlan, subnet: '', color, source: null, port: '' }
  lab.networks.push(n)
  return n
}

/** "Access, VLAN 10" or "Trunk, native VLAN 1, tagged 10 20". Empty when nothing is known of the port. */
export function portVlans(lab: Lab, p: Port): string {
  const net = (id: string) => lab.networks.find((n) => n.id === id)
  const long = (id: string) => { const n = net(id); return n?.vlan == null ? n?.name ?? '' : `VLAN ${n.vlan}` }
  if (p.type === 'wifi' || (!p.untagged && !p.tagged.length)) return ''
  if (p.mode === 'access') return `Access, ${long(p.untagged!)}`
  const tagged = p.tagged.map((id) => net(id)).sort((a, b) => (a?.vlan ?? 0) - (b?.vlan ?? 0)).map((n) => n?.vlan ?? n?.name)
  return ['Trunk', p.untagged && `native ${long(p.untagged)}`, tagged.length && `tagged ${tagged.join(' ')}`].filter(Boolean).join(', ')
}

export const findPort = (lab: Lab, e: End) =>
  lab.devices.find((d) => d.id === e.device)?.ports.find((p) => p.id === e.port)
export const sameEnd = (a: End, b: End) => a.device === b.device && a.port === b.port
export const linkAt = (lab: Lab, e: End) => lab.links.find((l) => sameEnd(l.a, e) || sameEnd(l.b, e))

/** Why these two ports can't be linked, or null when they can. */
export function linkRefusal(lab: Lab, a: End, b: End): string | null {
  const pa = findPort(lab, a)
  const pb = findPort(lab, b)
  if (!pa || !pb) return 'That port no longer exists'
  if (a.device === b.device) return "A device can't be connected to itself"
  if ((pa.type === 'wifi') !== (pb.type === 'wifi')) return 'A Wi-Fi port only connects to a Wi-Fi port'
  if (pa.type === 'wifi') {
    const twice = lab.links.some((l) => (sameEnd(l.a, a) && sameEnd(l.b, b)) || (sameEnd(l.a, b) && sameEnd(l.b, a)))
    return twice ? 'These two are connected already' : null
  }
  for (const [e, p] of [[a, pa], [b, pb]] as const) if (linkAt(lab, e)) return `Port ${p.name} already has a cable`
  return null
}

/** All devices running inside `id`, at any depth. */
export function descendants(lab: Lab, id: string): Device[] {
  return lab.devices.filter((d) => d.parent === id).flatMap((d) => [d, ...descendants(lab, d.id)])
}

export function removeDevice(lab: Lab, id: string): void {
  const gone = new Set([id, ...descendants(lab, id).map((d) => d.id)])
  lab.devices = lab.devices.filter((d) => !gone.has(d.id))
  lab.links = lab.links.filter((l) => !gone.has(l.a.device) && !gone.has(l.b.device))
  lab.pairs = lab.pairs.filter((p) => !gone.has(p.primary) && !gone.has(p.standby))
  for (const n of lab.networks) if (n.source && gone.has(n.source)) n.source = null
  for (const d of lab.devices) if (d.uplinks.some((u) => gone.has(u))) d.uplinks = d.uplinks.filter((u) => !gone.has(u))
}

/** What has a place in the building. */
export const isPlaceable = (d: Device) => !d.parent && ['router', 'switch', 'ap'].includes(d.kind)

/** Puts a device on a floor, where there is room, or takes it out of the building. */
export function placeOn(lab: Lab, id: string, floor: string | null): void {
  const d = lab.devices.find((x) => x.id === id)
  if (!d || d.floor === floor) return
  d.floor = floor
  if (!floor) return
  const there = lab.devices.filter((x) => x.floor === floor && x.id !== id)
  const room = (x: number, y: number) => Math.min(9, ...there.map((o) => Math.hypot(o.fx - x, o.fy - y)))
  let best = -1
  for (const y of [0.5, 0.25, 0.75, 0.12, 0.88]) for (const x of [0.5, 0.25, 0.75, 0.1, 0.9]) {
    const r = Math.min(room(x, y), 0.24) // far enough is good enough: the first such place wins
    if (r > best + 1e-9) { best = r; d.fx = x; d.fy = y }
  }
}

export function removeFloor(lab: Lab, id: string): void {
  lab.floors = lab.floors.filter((f) => f.id !== id)
  for (const d of lab.devices) if (d.floor === id) d.floor = null
}

/** What the user told about who is plugged into what, except where cables say it already. */
export function toldLinks(lab: Lab): { low: string; up: string }[] {
  const group = new Map(lab.devices.filter((d) => !d.parent).map((d) => [d.id, d.id]))
  const top = (id: string): string => { while (group.get(id) !== id) id = group.get(id)!; return id }
  for (const l of lab.links) if (group.has(l.a.device) && group.has(l.b.device)) group.set(top(l.a.device), top(l.b.device))
  return lab.devices.flatMap((d) => (d.parent ? [] : d.uplinks.filter((u) => group.has(u) && top(u) !== top(d.id)).map((up) => ({ low: d.id, up }))))
}

export const pairOf = (lab: Lab, id: string) => lab.pairs.find((p) => p.primary === id || p.standby === id)

export function removePort(lab: Lab, e: End): void {
  const d = lab.devices.find((x) => x.id === e.device)
  if (d) d.ports = d.ports.filter((p) => p.id !== e.port)
  lab.links = lab.links.filter((l) => !sameEnd(l.a, e) && !sameEnd(l.b, e))
}

export const typeLabel = (lab: Lab, d: Pick<Device, 'kind' | 'type'>) => lab.types.find((t) => t.id === d.type)?.name ?? KINDS[d.kind].label

/** Why a type can't get this name, or null when it can. */
export function typeRefusal(lab: Lab, name: string): string | null {
  const n = name.trim().toLowerCase()
  if (!n) return 'Give the type a name'
  return [...KIND_LIST.map((k) => KINDS[k].label), ...lab.types.map((t) => t.name)].some((x) => x.toLowerCase() === n) ? 'There is a type with this name already' : null
}

/** Its devices go back to the built-in type. */
export function removeType(lab: Lab, id: string): void {
  lab.types = lab.types.filter((t) => t.id !== id)
  for (const d of lab.devices) if (d.type === id) d.type = null
}

export function removeNetwork(lab: Lab, id: string): void {
  lab.networks = lab.networks.filter((n) => n.id !== id)
  for (const p of lab.devices.flatMap((d) => d.ports)) {
    if (p.untagged === id) p.untagged = null
    p.tagged = p.tagged.filter((t) => t !== id)
  }
}

/** Puts a device inside another one (it leaves the canvas, so its cables go), or back on the canvas. */
export function setParent(lab: Lab, id: string, parent: string | null): void {
  const d = lab.devices.find((x) => x.id === id)
  if (!d) return
  if (parent) {
    d.rack = null
    d.floor = null
    lab.links = lab.links.filter((l) => l.a.device !== id && l.b.device !== id)
  } else {
    let host = lab.devices.find((x) => x.id === d.parent)
    while (host?.parent) host = lab.devices.find((x) => x.id === host!.parent)
    if (host) Object.assign(d, { x: host.x + 60, y: host.y + 220 })
  }
  d.parent = parent
}

// ---------- switch ports

export function setMode(p: Port, mode: PortMode): void {
  p.mode = mode
  if (mode === 'access') p.tagged = []
}

/** The network a port is in without a tag: the VLAN of an access port, the native VLAN of a trunk. */
export function setUntagged(p: Port, id: string | null): void {
  p.untagged = id
  p.tagged = p.tagged.filter((t) => t !== id)
}

/** Tagging a VLAN makes the port a trunk. */
export function setTagged(p: Port, id: string, on: boolean): void {
  if (!on) p.tagged = p.tagged.filter((t) => t !== id)
  else if (p.untagged !== id && !p.tagged.includes(id)) {
    p.mode = 'trunk'
    p.tagged = [...p.tagged, id]
  }
}

const numbered = (name: string) => {
  const m = /^(.*?)(\d+)$/.exec(name)
  return m && { prefix: m[1], n: Number(m[2]) }
}

/** "1-12, 15, SFP1-2" */
export function portRanges(names: string[]): string {
  const runs: { first: string; prefix: string | null; from: number; to: number }[] = []
  for (const name of names) {
    const x = numbered(name)
    const last = runs[runs.length - 1]
    if (x && last && last.prefix === x.prefix && last.to + 1 === x.n) last.to = x.n
    else runs.push({ first: name, prefix: x ? x.prefix : null, from: x?.n ?? 0, to: x?.n ?? 0 })
  }
  return runs.map((r) => (r.to > r.from ? `${r.first}-${r.to}` : r.first)).join(', ')
}

/** The ports meant by "1-12, 15, SFP1-2", or the part that matches none. */
export function pickPorts(ports: Port[], text: string): { ids: string[] } | { unknown: string } {
  const ids = new Set<string>()
  for (const part of text.split(',').map((s) => s.trim()).filter(Boolean)) {
    const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
    let found = ports.filter((p) => same(p.name, part))
    const range = /^(.*?)(\d+)\s*-\s*(.*?)(\d+)$/.exec(part)
    if (!found.length && range && (!range[3] || same(range[3], range[1])))
      found = ports.filter((p) => {
        const x = numbered(p.name)
        return x && same(x.prefix, range[1]) && x.n >= Number(range[2]) && x.n <= Number(range[4])
      })
    if (!found.length) return { unknown: part }
    for (const p of found) ids.add(p.id)
  }
  return { ids: [...ids] }
}

export interface PortPlan { rj45: number; sfp: number; rj45Speed: number; sfpSpeed: number }

const surplus = (d: Device, plan: PortPlan) =>
  (['rj45', 'sfp'] as const).flatMap((t) => d.ports.filter((p) => p.type === t).slice(plan[t]))

/** How many cables `setWiredPorts` would remove. */
export const cablesLost = (lab: Lab, d: Device, plan: PortPlan) =>
  surplus(d, plan).filter((p) => linkAt(lab, { device: d.id, port: p.id })).length

/** Gives a device this many RJ45 and SFP ports. The first ones stay as they are; the speeds are for new ports. */
export function setWiredPorts(lab: Lab, id: string, plan: PortPlan): void {
  const d = lab.devices.find((x) => x.id === id)
  if (!d) return
  for (const p of surplus(d, plan)) removePort(lab, { device: id, port: p.id })
  for (const type of ['rj45', 'sfp'] as const) {
    let n = 1
    while (d.ports.filter((p) => p.type === type).length < plan[type]) {
      const name = (type === 'sfp' ? 'SFP' : '') + n++
      if (!d.ports.some((p) => p.name === name)) d.ports.push({ ...newPort(name, type), speed: plan[`${type}Speed`] })
    }
  }
  const order = { rj45: 0, sfp: 1, wifi: 2 }
  d.ports.sort((a, b) => order[a.type] - order[b.type])
}

/** Every cable between the same two devices as `link`, itself included. */
export function parallelCables(lab: Lab, link: Link): Link[] {
  const pair = (l: Link) => [l.a.device, l.b.device].sort().join()
  return lab.links.filter((l) => pair(l) === pair(link) && findPort(lab, l.a)?.type !== 'wifi')
}

// ---------- racks

/** Why the device can't go there, or null when it can. */
export function rackRefusal(lab: Lab, id: string, rack: string, u: number, height: number): string | null {
  const r = lab.racks.find((x) => x.id === rack)
  if (!r) return 'That rack no longer exists'
  if (u < 1 || u + height - 1 > r.units) return `It doesn't fit: ${r.name} has ${r.units} units`
  const other = lab.devices.find((d) => d.id !== id && d.rack === rack && d.u < u + height && u < d.u + d.height)
  return other ? `${other.name} is already there` : null
}

/** The lowest free place for a device of this height, or null when the rack is full. */
export function freeUnit(lab: Lab, id: string, rack: string, height: number): number | null {
  const units = lab.racks.find((r) => r.id === rack)?.units ?? 0
  for (let u = 1; u <= units; u++) if (!rackRefusal(lab, id, rack, u, height)) return u
  return null
}

export function removeRack(lab: Lab, id: string): void {
  lab.racks = lab.racks.filter((r) => r.id !== id)
  for (const d of lab.devices) if (d.rack === id) d.rack = null
}

const IP = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/
export const isIp = (s: string) => IP.test(s) && !/(^|\.)0\d/.test(s)
export const isMac = (s: string) => /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/i.test(s)
export const isUrl = (s: string) => /^https?:\/\/\S+$/i.test(s)
export const isSubnet = (s: string) => {
  const [ip, bits, rest] = s.split('/')
  return rest === undefined && isIp(ip) && /^\d{1,2}$/.test(bits ?? '') && Number(bits) <= 32
}
const ipNumber = (ip: string) => ip.split('.').reduce((n, p) => n * 256 + Number(p), 0)
export function inSubnet(ip: string, subnet: string): boolean {
  const [base, bits] = subnet.split('/')
  const size = 2 ** (32 - Number(bits))
  return Math.floor(ipNumber(ip) / size) === Math.floor(ipNumber(base) / size)
}

/** The first and last address devices can have in it. */
export function subnetRange(subnet: string): string {
  const [base, bits] = subnet.split('/')
  const size = 2 ** (32 - Number(bits))
  const first = Math.floor(ipNumber(base) / size) * size
  const text = (n: number) => [24, 16, 8, 0].map((s) => Math.floor(n / 2 ** s) % 256).join('.')
  return size < 4 ? text(first) : `${text(first + 1)} – ${text(first + size - 2)}`
}

/** The network a device belongs to: by its address, else by the first port that is in one. */
export function networkOf(lab: Lab, d: Device): Network | undefined {
  const byIp = d.ip ? lab.networks.find((n) => n.subnet && inSubnet(d.ip, n.subnet)) : undefined
  if (byIp) return byIp
  const port = d.ports.find((p) => p.untagged)
  return port && lab.networks.find((n) => n.id === port.untagged)
}

export interface Problem { text: string; device?: string; link?: string }

export function problems(lab: Lab): Problem[] {
  const found: Problem[] = []
  const name = (id: string) => lab.devices.find((d) => d.id === id)?.name ?? '?'
  const netName = (id: string | null) => lab.networks.find((n) => n.id === id)?.name ?? '?'

  for (const [field, label] of [['ip', 'IP'], ['mac', 'MAC']] as const) {
    const byValue = new Map<string, Device[]>()
    for (const d of lab.devices) if (d[field]) byValue.set(d[field], [...(byValue.get(d[field]) ?? []), d])
    for (const [value, ds] of byValue)
      if (ds.length > 1) found.push({ text: `${label} ${value} is used by ${ds.map((d) => d.name).join(' and ')}`, device: ds[1].id })
  }
  const vlans = new Map<number, string>()
  for (const n of lab.networks) {
    if (n.vlan === null) continue
    const other = vlans.get(n.vlan)
    if (other) found.push({ text: `VLAN ${n.vlan} is used by both ${other} and ${n.name}` })
    vlans.set(n.vlan, n.name)
  }
  for (const d of lab.devices) {
    const ids = new Set(d.ports.map((p) => p.untagged).filter(Boolean))
    const nets = lab.networks.filter((n) => ids.has(n.id) && n.subnet)
    const trunk = d.ports.some((p) => p.mode === 'trunk')
    if (d.ip && nets.length && !trunk && !nets.some((n) => inSubnet(d.ip, n.subnet)))
      found.push({ text: `${d.name}: ${d.ip} is outside ${nets.map((n) => `${n.name} (${n.subnet})`).join(', ')}`, device: d.id })
  }
  for (const l of lab.links) {
    const a = findPort(lab, l.a)
    const b = findPort(lab, l.b)
    if (a?.untagged && b?.untagged && a.untagged !== b.untagged)
      found.push({
        text: `${name(l.a.device)} port ${a.name} is in ${netName(a.untagged)}, but ${name(l.b.device)} port ${b.name} is in ${netName(b.untagged)}`,
        link: l.id,
      })
    if (!a || !b || a.type === 'wifi') continue
    if (a.mode !== b.mode) {
      // A PC or server on a trunk is fine: it just uses the untagged network. Between network gear it is a mistake.
      const gear = [l.a, l.b].every((e) => ['switch', 'router'].includes(lab.devices.find((d) => d.id === e.device)!.kind))
      if (gear)
        found.push({ text: `${name(l.a.device)} port ${a.name} is ${a.mode}, but ${name(l.b.device)} port ${b.name} is ${b.mode}`, link: l.id })
    } else if (a.mode === 'trunk') {
      for (const [has, hasEnd, lacks, lacksEnd] of [[a, l.a, b, l.b], [b, l.b, a, l.a]] as const) {
        const missing = has.tagged.filter((t) => !lacks.tagged.includes(t))
        if (missing.length)
          found.push({
            text: `${name(hasEnd.device)} port ${has.name} tags ${missing.map(netName).join(', ')}, but ${name(lacksEnd.device)} port ${lacks.name} doesn't`,
            link: l.id,
          })
      }
    }
    if (l.lacp && parallelCables(lab, l).filter((x) => x.lacp).length < 2)
      found.push({ text: `The LACP bond between ${name(l.a.device)} and ${name(l.b.device)} has only one cable`, link: l.id })
  }
  const tagged = new Set(lab.devices.flatMap((d) => d.ports.flatMap((p) => p.tagged)))
  for (const n of lab.networks)
    if (n.vlan === null && tagged.has(n.id)) found.push({ text: `${n.name} is tagged on a trunk, but has no VLAN number` })
  return found
}
