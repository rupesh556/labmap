// What each VLAN is for, which device it comes from and on which port. Not what is in it.
import type { Subnet } from './api'
import { netLabel, removeDevice, type Device, type Lab, type Network, type Port } from './model'

export interface Lane {
  id: string; net?: Network; vlan: number | null; name: string; cidr: string; subnets: Subnet[]
  /** The device it comes from, and its port or interface there. `sure` is false when it is only the likely one. */
  from?: Device; port: string; sure: boolean
}

const unnamed = (d: Device) => d.name === d.ip || d.name === `Router ${d.ip}`

/** The firewall that does the work, as far as is known. */
export function mainWall(lab: Lab): Device | undefined {
  const top = lab.devices.filter((d) => d.kind === 'router' && !d.parent)
  const pair = lab.pairs.find((p) => top.some((d) => d.id === p.primary))
  const out = lab.devices.filter((d) => d.kind === 'internet').map((d) => d.id)
  const near = (d: Device) => Number(d.uplinks.some((u) => out.includes(u)) || lab.links.some((l) => (l.a.device === d.id && out.includes(l.b.device)) || (l.b.device === d.id && out.includes(l.a.device))))
  return top.find((d) => d.id === pair?.primary) ?? [...top].sort((a, b) => near(b) - near(a) || b.addresses.length - a.addresses.length)[0]
}

/** Boxes that are only a gateway address: most likely the VLANs of the one firewall, and no firewalls of their own. */
export function strayGateways(lab: Lab, main = mainWall(lab)): Device[] {
  return lab.devices.filter((d) => d.kind === 'router' && !d.parent && !!main && d.id !== main.id && !!d.ip && unnamed(d) && !d.notes && !d.rack && !d.type
    && !lab.pairs.some((p) => [p.primary, p.standby].includes(d.id)) && !lab.links.some((l) => !l.auto && [l.a.device, l.b.device].includes(d.id)))
}

/** Makes them addresses of the firewall. */
export function foldGateways(lab: Lab, main: Device, stray: Device[]): void {
  const gone = new Set(stray.map((d) => d.id))
  const to = lab.devices.find((d) => d.id === main.id)!
  to.addresses = [...new Set([...to.addresses, ...stray.flatMap((d) => [d.ip, ...d.addresses])])].filter((ip) => ip !== to.ip).slice(0, 500)
  for (const n of lab.networks) if (n.source && gone.has(n.source)) n.source = to.id
  for (const d of lab.devices) if (d.uplinks.some((u) => gone.has(u))) d.uplinks = [...new Set(d.uplinks.map((u) => (gone.has(u) ? to.id : u)))].filter((u) => u !== d.id)
  for (const id of gone) removeDevice(lab, id)
}

export const carries = (p: Port, id: string) => p.untagged === id || p.tagged.includes(id)

export function lanes(lab: Lab, subnets: Subnet[]): Lane[] {
  const wall = mainWall(lab)
  const make = (id: string, net: Network | undefined, vlan: number | null, name: string, mine: Subnet[]): Lane => {
    const told = net?.source ? lab.devices.find((d) => d.id === net.source) : undefined
    const owner = told ?? lab.devices.find((d) => mine.some((s) => s.gateway && (s.gateway === d.ip || d.addresses.includes(s.gateway))))
    const from = owner ?? wall
    return { id, net, vlan, name, subnets: mine, cidr: mine[0]?.cidr ?? net?.subnet ?? '', from, sure: !!owner, port: net?.port || mine.find((s) => s.port)?.port || (net && from ? from.ports.filter((p) => carries(p, net.id)).map((p) => p.name).join(', ') : '') }
  }
  const out: Lane[] = [], taken = new Set<string>()
  for (const net of lab.networks) {
    const mine = subnets.filter((s) => s.cidr === net.subnet || (net.vlan !== null && s.vlan === net.vlan))
    if (net.vlan === null && !mine.length && !net.subnet && !net.source && !lab.devices.some((d) => d.ports.some((p) => carries(p, net.id)))) continue
    mine.forEach((s) => taken.add(s.cidr))
    out.push(make(net.id, net, net.vlan, net.name, mine))
  }
  for (const s of subnets) if (!taken.has(s.cidr)) out.push(make(s.cidr, undefined, s.vlan, s.name, [s]))
  return out.sort((a, b) => (a.vlan ?? 5000) - (b.vlan ?? 5000))
}

export const laneTitle = (l: Lane) => (l.net ? netLabel(l.net) : l.vlan ? `${l.vlan} · ${l.name || 'VLAN'}` : l.name || l.cidr)

/** The VLANs on one device: those that come from it, and on a switch those that its ports carry. */
export function lanesOn(lab: Lab, all: Lane[], id: string): Lane[] {
  const active = lab.pairs.find((p) => p.standby === id)?.primary ?? id
  const d = lab.devices.find((x) => x.id === active)
  return all.filter((l) => l.from?.id === active || (d?.kind === 'switch' && !!l.net && d.ports.some((p) => carries(p, l.net!.id))))
}
