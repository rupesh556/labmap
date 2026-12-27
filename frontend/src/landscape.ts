// The whole network as a landscape: internet on top, then the firewalls and switches, and the VLANs as islands when asked for.
import type { Subnet, TreeNode } from './api'
import { buildGraph, type Edge, type Graph, type Hop, type Node } from './graph'
import { layers, LOOSE, type Zone } from './Infra'
import type { Lab } from './model'
import { laneTitle } from './lanes'
import type { Sync } from './api'

/** For LANs without a VLAN colour. */
const PALETTE = ['#4cc9f0', '#f72585', '#ffd166', '#06d6a0', '#b388ff', '#ff8c42', '#8ac926', '#ff5d73', '#5e8bff', '#e056fd', '#ff9ff3', '#c6e377', '#ffa8a8', '#9ad0ff']
const DECK = 'deck'

export interface Lan extends Zone { color: string; title: string }
/** `starts`: where data sets off for the internet. */
export interface World { graph: Graph; lans: Lan[]; starts: { id: string; color: string }[]; switches: number; loose: number }

export function buildWorld(lab: Lab, syncs: Record<string, Sync>, roots: TreeNode[], subnets: Subnet[], vlans: boolean): World {
  const isUp = (device: string, port: string) => {
    const p = lab.devices.find((d) => d.id === device)?.ports.find((x) => x.id === port)
    return !!p && p.ifindex !== null && !!syncs[device]?.up[p.ifindex]
  }
  const real = buildGraph(lab, syncs)
  const { boxes, lines, zones } = layers(lab, real, roots, subnets, isUp)
  const device = new Map(lab.devices.map((d) => [d.id, d]))

  let next = 0
  const taken = new Set(zones.map((z) => z.net?.color.toLowerCase()))
  const free = PALETTE.filter((c) => !taken.has(c))
  const lans = zones.map((z): Lan => ({ ...z, color: z.net?.color ?? free[next++ % free.length], title: laneTitle(z) }))

  const nodes = new Map<string, Node>()
  const edges: Edge[] = []
  const link = (id: string, a: string, b: string, there: number | null = null, back: number | null = null, guess = false) =>
    edges.push({ id, a: { node: a, port: null }, b: { node: b, port: null }, there, back, guess })

  // The islands on the ground
  const lands = (vlans ? lans : []).map((l): Node => ({ id: `lan ${l.id}`, name: l.title, kind: 'other', ports: [], x: 0, y: 0, z: 0, w: 3.6, h: 0.16, d: 1.7, color: l.color, land: true }))
  const area = lands.reduce((s, n) => s + (n.w + 1.4) * (n.d + 1.8), 0)
  shelves(lands, Math.max(20, Math.sqrt(area * 2.1)), 1.4, 1.8)

  const tiers = [...new Set(boxes.map((b) => b.tier))].sort((a, b) => b - a)
  // High enough to see the LANs below it
  const deep = lands.length ? Math.max(...lands.map((n) => n.z + n.d / 2)) : 0
  let y = lands.length ? Math.max(5.2, tiers[0] === LOOSE ? deep * 0.62 + 3 : 0) : 0
  const heights = new Map<number, number>()
  for (const t of tiers) { heights.set(t, y); y += t === 1 ? 4 : 3.6 }
  for (const tier of [...tiers].reverse()) {
    const y = heights.get(tier)!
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
      nodes.set(DECK, { id: DECK, name: `${row.length} ${row.length === 1 ? 'switch' : 'switches'}`, kind: 'switch', ports: [], x: 0, y: y - 0.4, z: 0, w, h: 0.12, d, color: '#3ddbd9', land: true })
      for (const n of row) n.y = y
    } else {
      // Next to what they are plugged into, so that cables cross less
      const over = (n: Node) => { const up = lines.filter((l) => l.to === n.id && nodes.has(l.from)); return up.length ? up.reduce((s, l) => s + nodes.get(l.from)!.x, 0) / up.length : 0 }
      row.sort((a, b) => over(a) - over(b))
      shelves(row, 30, 1.6, 2.2)
    }
    for (const n of row) nodes.set(n.id, n)
  }
  for (const n of lands) nodes.set(n.id, n)
  for (const l of lines) link(l.id, l.from, l.to, l.down, l.up, !l.cables)

  // Where the cables of the switches aren't known, data still goes through them on its way to the firewall
  const deck = nodes.has(DECK)
  const placed = boxes.some((b) => b.kind === 'switch' && b.tier !== LOOSE)
  const wall = boxes.filter((b) => b.kind === 'router')
  const via = deck && !placed
  if (via && wall[0]) link(`${wall[0].id} ${DECK}`, wall[0].id, DECK, null, null, true)
  if (vlans) for (const l of lans) for (const id of via && !l.drawn ? [DECK] : l.at) link(`${id} ${l.id}`, id, `lan ${l.id}`, null, null, !l.drawn)
  // Without the VLANs, data sets off at the switches where the network ends
  const ends = boxes.filter((b) => b.tier !== LOOSE && b.kind !== 'internet' && b.kind !== 'router' && !lines.some((l) => l.from === b.id)).map((b) => b.id)
  if (via) ends.push(DECK)
  if (!ends.length) ends.push(...wall.map((b) => b.id))
  const starts = vlans && lans.length ? lans.map((l) => ({ id: `lan ${l.id}`, color: l.color })) : ends.map((id, i) => ({ id, color: PALETTE[i % PALETTE.length] }))
  return { graph: { nodes, edges, loose: 0 }, lans, starts, switches: boxes.filter((b) => b.kind === 'switch').length, loose: boxes.filter((b) => b.tier === LOOSE).length }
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

/** The way from a VLAN or a switch out to the internet, or to its firewall when no internet is drawn. Not through what is off or waiting. */
export function wayOut(world: Pick<World, 'graph'>, start: string, blocked: Set<string>): Hop[] {
  const { nodes, edges } = world.graph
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
