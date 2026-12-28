// What the 3D view shows: the devices with their places, the cables with the data measured on them, and the way data takes.
import type { PairState, Sync } from './api'
import { networkOf, toldLinks, type Device, type Kind, type Lab, type Port } from './model'

export interface Node { id: string; name: string; kind: Kind; device?: Device; ports: Port[]; x: number; y: number; z: number; w: number; h: number; d: number
  /** Not in the lab: a switch reports it on this port. */
  seen?: boolean
  /** Its own colour, and for each port the colour of its VLAN when it has a link. */
  color?: string; lights?: (string | null)[]
  /** A LAN with its devices on it, or the ground that switches stand on. */
  land?: boolean
  /** Its name is only shown when it is chosen. */
  quiet?: boolean }
export interface FlowEnd { node: string; port: Port | null }
/** Mbit/s at the last check, from a to b and from b to a. Null when no followed switch has this cable. */
export interface Edge { id: string; a: FlowEnd; b: FlowEnd; there: number | null; back: number | null
  /** Connected somehow, but no cable is known. */
  guess?: boolean }
export interface Hop { edge: Edge; reverse: boolean }
export interface Graph { nodes: Map<string, Node>; edges: Edge[]; loose: number }

const NETWORK_GEAR: Kind[] = ['internet', 'router', 'switch', 'ap']
const STEP = 2.7

export function buildGraph(lab: Lab, syncs: Record<string, Sync>): Graph {
  const nodes = new Map<string, Node>()
  const edges: Edge[] = []
  const add = (id: string, name: string, kind: Kind, ports: Port[], more: Partial<Node> = {}) => {
    const wired = ports.filter((p) => p.type !== 'wifi').slice(0, 60)
    const [w, h, d] = kind === 'internet' ? [1.8, 1.8, 1.8] : kind === 'switch' ? [Math.max(2.4, Math.ceil(wired.length / 2) * 0.2 + 0.7), 0.7, 1.4]
      : kind === 'router' ? [Math.max(2.4, Math.min(12, wired.length) * 0.3 + 0.6), 0.55, 1.3] : [0.95, 0.65, 0.6]
    nodes.set(id, { id, name, kind, ports: wired, x: 0, y: 0, z: 0, w, h, d, ...more })
  }
  const find = (e: { device: string; port: string }) => {
    const device = lab.devices.find((d) => d.id === e.device)!
    return { device, port: device.ports.find((p) => p.id === e.port)! }
  }
  const measured = (device: string, p: Port) => (p.ifindex === null ? undefined : syncs[device]?.traffic[p.ifindex])
  const cabled = new Set<string>()
  for (const l of lab.links) {
    const [a, b] = [find(l.a), find(l.b)]
    for (const { device, port } of [a, b]) {
      cabled.add(`${device.id} ${port.id}`)
      if (!nodes.has(device.id)) add(device.id, device.name, device.kind, device.ports, { device })
    }
    const ta = measured(a.device.id, a.port)
    const tb = measured(b.device.id, b.port)
    edges.push({ id: l.id, a: { node: a.device.id, port: a.port }, b: { node: b.device.id, port: b.port }, there: ta?.[1] ?? tb?.[0] ?? null, back: ta?.[0] ?? tb?.[1] ?? null })
  }
  // Plugged into each other, as the user told: on which ports nobody knows
  for (const { low, up } of toldLinks(lab)) {
    for (const id of [up, low]) if (!nodes.has(id)) { const d = lab.devices.find((x) => x.id === id)!; add(id, d.name, d.kind, d.ports, { device: d }) }
    edges.push({ id: `told ${up} ${low}`, a: { node: up, port: null }, b: { node: low, port: null }, there: null, back: null, guess: true })
  }
  const colorOf = (id: string | null) => lab.networks.find((n) => n.id === id)?.color
  // What the switches see on ports without a drawn cable
  for (const d of lab.devices) {
    const sync = syncs[d.id]
    if (!sync || d.parent) continue
    for (const p of d.ports) {
      if (p.ifindex === null || cabled.has(`${d.id} ${p.id}`) || !sync.up[p.ifindex]) continue
      const s = sync.seen[p.ifindex]
      const id = `${d.id}:${p.id}`
      if (!nodes.has(d.id)) add(d.id, d.name, d.kind, d.ports, { device: d })
      add(id, s?.neighbour || (s && s.count > 1 ? `${s.count} devices` : s?.names[0]) || 'Unknown device', 'other', [], { seen: true, color: colorOf(p.untagged) })
      const t = measured(d.id, p)
      edges.push({ id: `seen ${id}`, a: { node: d.id, port: p }, b: { node: id, port: null }, there: t?.[1] ?? null, back: t?.[0] ?? null })
    }
  }
  // What LabMap reads is shown, also before a cable is known
  for (const d of lab.devices) if (syncs[d.id]?.read && !d.parent && !nodes.has(d.id)) add(d.id, d.name, d.kind, d.ports, { device: d })
  for (const n of nodes.values()) {
    const up = syncs[n.id]?.up
    if (up) n.lights = n.ports.map((p) => (p.ifindex !== null && up[p.ifindex] ? (p.mode === 'access' && colorOf(p.untagged)) || '#ffffff' : null))
  }
  place(nodes, edges)
  return { nodes, edges, loose: lab.devices.filter((d) => !d.parent && !nodes.has(d.id)).length }
}

/** Internet on top, then routers and firewalls, then every switch above what is plugged into it. */
function place(nodes: Map<string, Node>, edges: Edge[]): void {
  const near = new Map<string, string[]>([...nodes.keys()].map((id) => [id, []]))
  for (const { a, b } of edges) { near.get(a.node)!.push(b.node); near.get(b.node)!.push(a.node) }
  const tier = new Map<string, number>()
  for (const n of nodes.values()) if (n.kind === 'internet') tier.set(n.id, 0); else if (n.kind === 'router') tier.set(n.id, 1)
  const queue = [...tier.keys()].sort((a, b) => tier.get(a)! - tier.get(b)!)
  // Anything not connected to a router starts at its switch with the most cables
  const rest = [...nodes.values()].sort((a, b) => Number(b.kind === 'switch') - Number(a.kind === 'switch') || near.get(b.id)!.length - near.get(a.id)!.length)
  for (;;) {
    for (let id = queue.shift(); id !== undefined; id = queue.shift())
      for (const next of near.get(id)!) if (!tier.has(next)) { tier.set(next, Math.max(2, tier.get(id)! + 1)); queue.push(next) }
    const lone = rest.find((n) => !tier.has(n.id))
    if (!lone) break
    tier.set(lone.id, 2)
    queue.push(lone.id)
  }
  const children = new Map<string, Node[]>([...nodes.keys()].map((id) => [id, []]))
  const roots: Node[] = []
  for (const n of nodes.values()) {
    const t = tier.get(n.id)!
    if (t < 2) continue
    const parent = t > 2 ? near.get(n.id)!.find((m) => tier.get(m) === t - 1) : undefined
    if (parent) children.get(parent)!.push(n); else roots.push(n)
  }
  // In the order of the ports they are plugged into, so that cables cross less
  for (const [id, list] of children) {
    const at = (c: Node) => {
      const e = edges.find((x) => (x.a.node === id && x.b.node === c.id) || (x.b.node === id && x.a.node === c.id))!
      const port = (e.a.node === id ? e.a : e.b).port
      return nodes.get(id)!.ports.findIndex((p) => p.id === port?.id)
    }
    list.sort((a, b) => at(a) - at(b))
  }
  const gap = 0.9
  const split = (id: string) => {
    const all = children.get(id)!
    const leaves = all.filter((c) => !children.get(c.id)!.length && c.kind !== 'switch')
    const columns = Math.min(leaves.length, Math.max(4, Math.ceil(Math.sqrt(leaves.length * 2))))
    return { leaves, columns, branches: all.filter((c) => !leaves.includes(c)) }
  }
  const width = (n: Node): number => {
    const { columns, branches } = split(n.id)
    return Math.max(n.w, columns * 1.9 + branches.reduce((s, b) => s + width(b) + gap, 0))
  }
  const put = (n: Node, left: number, y: number) => {
    const { leaves, columns, branches } = split(n.id)
    const all = width(n)
    Object.assign(n, { x: left + all / 2, y })
    const inner = columns * 1.9 + branches.reduce((s, b) => s + width(b) + gap, 0)
    let at = left + (all - inner) / 2
    // Single devices in the middle, switches on both sides of them
    const half = Math.ceil(branches.length / 2)
    branches.forEach((b, i) => {
      if (i === half) at = leavesAt(at)
      put(b, at + gap / 2, y - STEP)
      at += width(b) + gap
    })
    if (branches.length <= half) leavesAt(at)
    function leavesAt(start: number) {
      leaves.forEach((c, i) => Object.assign(c, { x: start + (i % columns + 0.5) * 1.9, y: y - STEP, z: 1.6 + Math.floor(i / columns) * 1.8 }))
      return start + columns * 1.9
    }
  }
  let left = -roots.reduce((s, r) => s + width(r) + gap, -gap) / 2
  for (const r of roots) { put(r, left, -2 * STEP); left += width(r) + gap }
  for (const t of [0, 1]) {
    const row = [...nodes.values()].filter((n) => tier.get(n.id) === t)
    let x = -row.reduce((s, n) => s + n.w + 2.4, -2.4) / 2
    for (const n of row) { Object.assign(n, { x: x + n.w / 2, y: -t * STEP }); x += n.w + 2.4 }
  }
}

/** The one of each failover pair that doesn't pass data on. `failed`: imagine that this one is off. */
export function waiting(lab: Lab, pairs: Record<string, PairState>, failed: string | null): Set<string> {
  return new Set(lab.pairs.map((p) => {
    const active = pairs[p.id]?.active ?? p.primary
    if (failed === p.primary || failed === p.standby) return failed
    return active === p.primary ? p.standby : p.primary
  }))
}

/** The VLAN a device is in: what the switch port it is plugged into says, before its own details. */
function netOf(lab: Lab, g: Graph, n: Node): string | undefined {
  if (NETWORK_GEAR.includes(n.kind)) return undefined
  for (const e of g.edges)
    for (const [here, far] of [[e.a, e.b], [e.b, e.a]])
      if (here.node === n.id) { const id = far.port?.untagged ?? here.port?.untagged; if (id) return id }
  return n.device && networkOf(lab, n.device)?.id
}

/** The cables data takes between two devices, or null when nothing connects them. Between VLANs it goes through a router. */
export function route(lab: Lab, g: Graph, from: string, to: string, blocked: Set<string>): Hop[] | null {
  const a = g.nodes.get(from)
  const b = g.nodes.get(to)
  if (!a || !b || a === b) return null
  const near = new Map<string, Hop[]>()
  for (const edge of g.edges)
    for (const reverse of [false, true]) {
      const id = reverse ? edge.b.node : edge.a.node
      near.set(id, [...(near.get(id) ?? []), { edge, reverse }])
    }
  const carries = (e: Edge, net?: string) => !net || [e.a, e.b].every(({ node, port }) =>
    g.nodes.get(node)!.kind !== 'switch' || !port || (!port.untagged && !port.tagged.length) || port.untagged === net || port.tagged.includes(net))
  const search = (start: string, end: string, net: string | undefined, through: (n: Node) => boolean): Hop[] | null => {
    const paths = new Map<string, Hop[]>([[start, []]])
    const queue = [start]
    for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
      if (id === end) return paths.get(id)!
      if (id !== start && (blocked.has(id) || !through(g.nodes.get(id)!))) continue
      for (const h of near.get(id) ?? []) {
        const next = h.reverse ? h.edge.a.node : h.edge.b.node
        if (!paths.has(next) && carries(h.edge, net)) { paths.set(next, [...paths.get(id)!, h]); queue.push(next) }
      }
    }
    return null
  }
  const lan = (n: Node) => n.kind === 'switch' || n.kind === 'ap'
  const any = (n: Node) => n.kind !== 'internet'
  // A home router can be the switch in the middle too
  const leg = (x: string, y: string, net?: string) => (x === y ? [] : search(x, y, net, lan) ?? search(x, y, net, (n) => lan(n) || n.kind === 'router'))
  const outside = a.kind === 'internet' || b.kind === 'internet'
  const [na, nb] = [netOf(lab, g, a), netOf(lab, g, b)]
  if (!outside && (!na || !nb || na === nb)) return leg(from, to, na ?? nb)
  let best: Hop[] | null = null
  for (const r of g.nodes.values()) {
    if (r.kind !== 'router' || (blocked.has(r.id) && r !== a && r !== b)) continue
    const first = a.kind === 'internet' ? search(from, r.id, undefined, (n) => any(n) && n.kind !== 'switch') ?? search(from, r.id, undefined, any) : leg(from, r.id, na)
    const last = b.kind === 'internet' ? search(r.id, to, undefined, (n) => any(n) && n.kind !== 'switch') ?? search(r.id, to, undefined, any) : leg(r.id, to, nb)
    if (first && last && (!best || first.length + last.length < best.length)) best = [...first, ...last]
  }
  return best ?? (outside && ![...g.nodes.values()].some((n) => n.kind === 'router') ? search(from, to, undefined, any) : null)
}

export const mbit = (v: number | null) => (v === null ? 'not measured' : v > 0 && v < 0.1 ? '< 0.1 Mbit/s' : `${v < 10 ? Math.round(v * 10) / 10 : Math.round(v)} Mbit/s`)
