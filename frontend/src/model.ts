// The lab document and its rules. The server enforces the same ones in backend/app/models.py.

export type Kind =
  | 'internet' | 'router' | 'switch' | 'ap' | 'server' | 'nas' | 'vm' | 'container'
  | 'pc' | 'phone' | 'printer' | 'camera' | 'iot' | 'ups' | 'other'
export type PortType = 'rj45' | 'sfp' | 'wifi'
export type CheckMethod = 'none' | 'ping' | 'tcp' | 'http' | 'https'

export interface Network { id: string; name: string; vlan: number | null; subnet: string; color: string }
export interface Port { id: string; name: string; type: PortType; speed: number; untagged: string | null; tagged: string[] }
export interface Service { name: string; port: number }
export interface Device {
  id: string; kind: Kind; name: string; ip: string; mac: string; model: string; os: string; url: string; notes: string
  parent: string | null; x: number; y: number; ports: Port[]; services: Service[]
  check: { method: CheckMethod; port: number | null }
}
export interface End { device: string; port: string }
export interface Link { id: string; a: End; b: End; label: string }
export interface Lab { networks: Network[]; devices: Device[]; links: Link[] }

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
  return { id: uid(), name, type, speed: 1000, untagged: null, tagged: [] }
}

export function newDevice(kind: Kind, over: Partial<Device> = {}): Device {
  const t = KINDS[kind]
  return {
    id: uid(), kind, name: t.label, ip: '', mac: '', model: '', os: '', url: '', notes: '', parent: null, x: 0, y: 0,
    ports: [...t.ports.map((n) => newPort(n)), ...(t.wifi ? [newPort('wifi', 'wifi')] : [])],
    services: [], check: { method: 'none', port: null }, ...over,
  }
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
}

export function removePort(lab: Lab, e: End): void {
  const d = lab.devices.find((x) => x.id === e.device)
  if (d) d.ports = d.ports.filter((p) => p.id !== e.port)
  lab.links = lab.links.filter((l) => !sameEnd(l.a, e) && !sameEnd(l.b, e))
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
    lab.links = lab.links.filter((l) => l.a.device !== id && l.b.device !== id)
  } else {
    let host = lab.devices.find((x) => x.id === d.parent)
    while (host?.parent) host = lab.devices.find((x) => x.id === host!.parent)
    if (host) Object.assign(d, { x: host.x + 60, y: host.y + 220 })
  }
  d.parent = parent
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
    const trunk = d.ports.some((p) => p.tagged.length)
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
  }
  return found
}
