// The whole network as a landscape: internet on top, then the firewalls and switches, and every LAN as an island with its devices.
import type { Host, Subnet, TreeNode } from './api'
import { buildGraph, type Edge, type Graph, type Hop, type Node } from './graph'
import { layers, LOOSE, type Zone } from './Infra'
import { inSubnet, type Lab } from './model'
import type { Sync } from './api'

/** For LANs without a VLAN colour. */
const PALETTE = ['#4cc9f0', '#f72585', '#ffd166', '#06d6a0', '#b388ff', '#ff8c42', '#8ac926', '#ff5d73', '#5e8bff', '#e056fd', '#ff9ff3', '#c6e377', '#ffa8a8', '#9ad0ff']
const DRAWN = 150 // devices of one LAN; the label tells how many there are
const SPACE = 0.85
const DECK = 'deck'

export interface Dot { id: number; name: string; ip: string; kind: Host['kind'] }
export interface Lan extends Zone { color: string; hosts: Dot[]; title: string; range: string; gateway: string }
export interface World { graph: Graph; lans: Lan[]; switches: number; loose: number }

export function buildWorld(lab: Lab, syncs: Record<string, Sync>, roots: TreeNode[], subnets: Subnet[], hosts: Host[]): World {
  const isUp = (device: string, port: string) => {
    const p = lab.devices.find((d) => d.id === device)?.ports.find((x) => x.id === port)
    return !!p && p.ifindex !== null && !!syncs[device]?.up[p.ifindex]
  }
  const real = buildGraph(lab, syncs)
  const { boxes, lines, zones } = layers(lab, real, roots, subnets, hosts, isUp)
  const device = new Map(lab.devices.map((d) => [d.id, d]))
  const gear = boxes.map((b) => device.get(b.id)!)
  const isGear = (h: Host) => gear.some((d) => (h.mac && d.mac === h.mac) || d.ip === h.ip || d.addresses.includes(h.ip))

  let next = 0
  const taken = new Set(zones.map((z) => z.net?.color.toLowerCase()))
  const free = PALETTE.filter((c) => !taken.has(c))
  const lans: Lan[] = zones.map((z) => {
    const here = hosts.filter((h) => !h.hidden && !isGear(h) && z.subnets.some((s) => inSubnet(h.ip, s.cidr) && (s.scanned === null || h.last_seen >= s.scanned)))
    const cidr = z.subnets[0]?.cidr ?? ''
    return {
      ...z, color: z.net?.color ?? free[next++ % free.length], range: cidr, gateway: z.subnets[0]?.gateway ?? '',
      title: z.name && z.vlan && z.name !== `VLAN ${z.vlan}` ? `${z.name}, VLAN ${z.vlan}` : z.name || (z.vlan ? `VLAN ${z.vlan}` : cidr) || 'LAN',
      hosts: here.map((h) => {
        const d = lab.devices.find((x) => (h.mac && x.mac === h.mac) || x.ip === h.ip)
        return { id: h.id, name: d?.name ?? (h.hostname || h.maker || 'Unknown device'), ip: h.ip, kind: d?.kind ?? h.kind }
      }),
    }
  })

  const nodes = new Map<string, Node>()
  const edges: Edge[] = []
  const link = (id: string, a: string, b: string, there: number | null = null, back: number | null = null, guess = false) =>
    edges.push({ id, a: { node: a, port: null }, b: { node: b, port: null }, there, back, guess })

  // The islands on the ground
  const land = (l: Lan): Node => {
    const n = Math.min(l.hosts.length, DRAWN)
    const cols = Math.max(4, Math.ceil(Math.sqrt(n * 1.7)))
    const w = cols * SPACE + 0.7, d = Math.max(2, Math.ceil(n / cols)) * SPACE + 0.7
    return { id: `lan ${l.id}`, name: l.title, kind: 'other', ports: [], x: 0, y: 0, z: 0, w, h: 0.16, d, color: l.color, land: { cols, space: SPACE, hosts: l.hosts.slice(0, DRAWN) } }
  }
  const lands = lans.map(land)
  const area = lands.reduce((s, n) => s + (n.w + 1.4) * (n.d + 1.8), 0)
  shelves(lands, Math.max(20, Math.sqrt(area * 2.1)), 1.4, 1.8)

  const tiers = [...new Set(boxes.map((b) => b.tier))].sort((a, b) => b - a)
  // High enough to see the LANs below it
  const deep = lands.length ? Math.max(...lands.map((n) => n.z + n.d / 2)) : 0
  let y = lands.length ? Math.max(5.2, tiers[0] === LOOSE ? deep * 0.62 + 3 : 0) : 0
  for (const tier of tiers) {
    const row = boxes.filter((b) => b.tier === tier).map((b): Node => {
      const d = device.get(b.id)!
      const known = real.nodes.get(b.id)
      const wired = d.ports.filter((p) => p.type !== 'wifi').slice(0, 60)
      const read = b.kind === 'switch' && wired.length > 4
      const [w, h, deep] = b.kind === 'internet' ? [2.6, 2.6, 2.6] : b.kind === 'router' ? [3.4, 0.8, 1.7] : read ? [Math.max(2.4, Math.ceil(wired.length / 2) * 0.2 + 0.7), 0.7, 1.4] : [1.7, 0.45, 1.1]
      return { id: b.id, name: d.name, kind: b.kind, device: d, ports: read ? wired : [], lights: known?.lights, x: 0, y, z: 0, w, h, d: deep, quiet: tier === LOOSE }
    })
    if (tier === LOOSE) {
      shelves(row, Math.max(8, Math.min(26, Math.sqrt(row.length) * 4.6)), 0.6, 0.7)
      const w = Math.max(...row.map((n) => Math.abs(n.x) + n.w / 2)) * 2 + 1.2, d = Math.max(...row.map((n) => Math.abs(n.z) + n.d / 2)) * 2 + 1.2
      nodes.set(DECK, { id: DECK, name: `${row.length} ${row.length === 1 ? 'switch' : 'switches'}`, kind: 'switch', ports: [], x: 0, y: y - 0.4, z: 0, w, h: 0.12, d, color: '#3ddbd9', land: { cols: 1, space: 1, hosts: [] } })
      for (const n of row) n.y = y
    } else shelves(row, 30, 1.6, 2.2)
    for (const n of row) nodes.set(n.id, n)
    y += tier === 1 ? 4 : 3.6
  }
  for (const n of lands) nodes.set(n.id, n)
  for (const l of lines) link(l.id, l.from, l.to, l.down, l.up, !l.cables)

  // Where the cables of the switches aren't known, data still goes through them on its way to the firewall
  const deck = nodes.has(DECK)
  const placed = boxes.some((b) => b.kind === 'switch' && b.tier !== LOOSE)
  const wall = boxes.filter((b) => b.kind === 'router')
  const joined = new Set<string>()
  for (const l of lans) {
    const via = deck && !placed && !l.sure
    if (via) {
      link(`${DECK} ${l.id}`, DECK, `lan ${l.id}`, null, null, true)
      for (const id of l.at.length ? l.at : wall.slice(0, 1).map((b) => b.id)) if (!joined.has(id)) { joined.add(id); link(`${id} ${DECK}`, id, DECK, null, null, true) }
    } else for (const id of l.at) link(`${id} ${l.id}`, id, `lan ${l.id}`, null, null, !l.sure)
  }
  return { graph: { nodes, edges, loose: 0 }, lans, switches: boxes.filter((b) => b.kind === 'switch').length, loose: boxes.filter((b) => b.tier === LOOSE).length }
}

/** Puts things in rows, one behind the other, around the middle. */
function shelves(list: Node[], most: number, gapX: number, gapZ: number): void {
  const rows: Node[][] = []
  let wide = Infinity
  for (const n of list) {
    if (wide + n.w > most) { rows.push([]); wide = 0 }
    rows[rows.length - 1].push(n)
    wide += n.w + gapX
  }
  const deep = rows.map((r) => Math.max(...r.map((n) => n.d)))
  let z = -(deep.reduce((s, d) => s + d + gapZ, -gapZ)) / 2
  rows.forEach((r, i) => {
    let x = -(r.reduce((s, n) => s + n.w + gapX, -gapX)) / 2
    for (const n of r) { n.x = x + n.w / 2; n.z = z + deep[i] / 2; x += n.w + gapX }
    z += deep[i] + gapZ
  })
}

/** The way from a LAN out to the internet, or to its firewall when no internet is drawn. Not through what is off or waiting. */
export function wayOut(world: World, lan: string, blocked: Set<string>): Hop[] {
  const { nodes, edges } = world.graph
  const start = `lan ${lan}`
  const paths = new Map<string, Hop[]>([[start, []]])
  const queue = [start]
  let wall: Hop[] = []
  for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
    const kind = nodes.get(id)?.kind
    if (kind === 'internet') return paths.get(id)!
    if (kind === 'router' && !wall.length) wall = paths.get(id)!
    for (const edge of edges)
      for (const [here, far, reverse] of [[edge.a.node, edge.b.node, false], [edge.b.node, edge.a.node, true]] as const)
        if (here === id && !paths.has(far) && !blocked.has(far) && !far.startsWith('lan ')) { paths.set(far, [...paths.get(id)!, { edge, reverse }]); queue.push(far) }
  }
  return wall
}
