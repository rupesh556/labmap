// The port map: every switch and firewall with its ports, and which port each cable runs from and to.
import type { Subnet } from './api'
import type { Edge, Graph, Node } from './graph'
import { carries, lanes, lanesOn, laneTitle } from './lanes'
import { netLabel, portRanges, type Lab, type Port } from './model'

export interface Row { color: string; label: string; ports: string }
/** A port with a cable on the edge of a box. `port` is null when nobody knows which one it is. */
export interface Plug { edge: Edge; port: Port | null; x: number }
export interface Card { id: string; node: Node; x: number; y: number; w: number; h: number; rows: Row[]; more: number; ups: Plug[]; downs: Plug[] }
export interface Wire { edge: Edge; from: { x: number; y: number }; to: { x: number; y: number }; level: boolean }

const GEAR = ['internet', 'router', 'switch', 'ap']
const HEAD = 52, LINE = 21, MAX_ROWS = 8, GAP = 44, BETWEEN = 132, WIDE = 320, UP = 176, DOWN = 66
export const TRUNK = 'var(--trunk)'
export const UPLINK = 'var(--accent)'

/** The end that tells the VLANs of a cable: a port that has some. */
export const teller = (e: Edge): Port | null => [e.a.port, e.b.port].find((p) => p && (p.untagged || p.tagged.length)) ?? null

export const onCable = (e: Edge, net: string) => [e.a.port, e.b.port].some((p) => p && carries(p, net))

const number = (lab: Lab, id: string) => { const n = lab.networks.find((x) => x.id === id); return n ? String(n.vlan ?? n.name) : '' }

/** "Trunk 1, 10, 20", short enough for a label on the cable. */
export function wireLabel(lab: Lab, e: Edge): string {
  const p = teller(e)
  if (!p) return ''
  const ids = [...(p.untagged ? [p.untagged] : []), ...p.tagged].map((id) => number(lab, id)).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
  const shown = ids.slice(0, 4)
  return `${p.mode === 'trunk' ? 'Trunk' : 'Access'} ${shown.join(', ')}${ids.length > shown.length ? ` +${ids.length - shown.length}` : ''}`
}

/** Which ports are access ports of which VLAN, and which are trunks. On a firewall: the VLANs that come from it. */
export function portRows(lab: Lab, node: Node, subnets: Subnet[] = []): Row[] {
  if (node.kind === 'router')
    return lanesOn(lab, lanes(lab, subnets), node.id).map((l) => ({ color: l.net?.color ?? 'var(--neutral)', label: laneTitle(l), ports: l.port && `Port ${l.port}` }))
  if (node.kind !== 'switch') return []
  const names = (mine: Port[]) => portRanges(mine.map((p) => p.name))
  const trunks = node.ports.filter((p) => p.mode === 'trunk')
  return [
    ...(trunks.length ? [{ color: TRUNK, label: 'Trunk', ports: names(trunks) }] : []),
    ...[...lab.networks].sort((a, b) => (a.vlan ?? 5000) - (b.vlan ?? 5000)).flatMap((n) => {
      const mine = node.ports.filter((p) => p.mode === 'access' && p.untagged === n.id)
      return mine.length ? [{ color: n.color, label: netLabel(n), ports: names(mine) }] : []
    }),
  ]
}

/** The device itself and what it is connected to: in a large network that is easier to read. */
export function around(graph: Graph, id: string): Graph {
  const edges = graph.edges.filter((e) => e.a.node === id || e.b.node === id)
  const near = new Set([id, ...edges.flatMap((e) => [e.a.node, e.b.node])])
  return { ...graph, edges, nodes: new Map([...graph.nodes].filter(([n]) => near.has(n))) }
}

/** The ports that lead up, towards the firewall and the internet, and to what. Also those the user marked as uplink. */
export function uplinks(graph: Graph, id: string): { port: Port | null; to: string }[] {
  const y = (n: string) => graph.nodes.get(n)?.y ?? 0
  const found = graph.edges.flatMap((e) => [[e.a, e.b], [e.b, e.a]].filter(([here, far]) => here.node === id && y(far.node) > y(id)).map(([here, far]) => ({ port: here.port, to: graph.nodes.get(far.node)!.name })))
  const marked = (graph.nodes.get(id)?.ports ?? []).filter((p) => p.uplink && !found.some((f) => f.port?.id === p.id))
  return [...found, ...marked.map((port) => ({ port, to: '' }))]
}

/** Places the network gear in rows, from the internet down, with the cables from port to port. */
export function wiring(lab: Lab, graph: Graph, subnets: Subnet[] = []) {
  const nodes = [...graph.nodes.values()].filter((n) => !n.seen && GEAR.includes(n.kind))
  const here = new Set(nodes.map((n) => n.id))
  const edges = graph.edges.filter((e) => here.has(e.a.node) && here.has(e.b.node))
  const standby = new Set(lab.pairs.map((p) => p.standby))
  // The graph has them in rows already: the same height is the same row
  const levels = [...new Set(nodes.map((n) => n.y))].sort((a, b) => b - a)
  const tier = new Map(nodes.map((n) => [n.id, levels.indexOf(n.y)]))
  const cards = new Map<string, Card>()
  const rows = levels.map((y) => nodes.filter((n) => n.y === y).sort((a, b) => Number(standby.has(a.id)) - Number(standby.has(b.id)) || a.x - b.x))
  for (const n of nodes) {
    const plugs = edges.flatMap((e) => (e.a.node === n.id ? [{ edge: e, port: e.a.port, far: e.b.node }] : e.b.node === n.id ? [{ edge: e, port: e.b.port, far: e.a.node }] : []))
    const ups = plugs.filter((p) => tier.get(p.far)! < tier.get(n.id)!), downs = plugs.filter((p) => !ups.includes(p))
    const lead = n.kind === 'switch' || n.kind === 'ap' ? uplinks(graph, n.id) : []
    const all: Row[] = [...(lead.length ? [{ color: UPLINK, label: 'Uplink', ports: lead.map((u) => `${u.port?.name ?? '?'}${u.to && ` to ${u.to}`}`).join(', ') }] : []), ...portRows(lab, n, subnets)], shown = all.slice(0, all.length > MAX_ROWS ? MAX_ROWS - 1 : MAX_ROWS)
    cards.set(n.id, {
      id: n.id, node: n, x: 0, y: 0, w: Math.max(WIDE, ups.length * UP, downs.length * DOWN + 16), h: HEAD + (all.length ? Math.min(all.length, MAX_ROWS) * LINE + 12 : 16),
      rows: shown, more: all.length - shown.length, ups: ups.map((p) => ({ edge: p.edge, port: p.port, x: 0 })), downs: downs.map((p) => ({ edge: p.edge, port: p.port, x: 0 })),
    })
  }
  const length = (r: Node[]) => r.reduce((s, n) => s + cards.get(n.id)!.w + GAP, -GAP)
  const width = Math.max(0, ...rows.map(length)) + 48
  let y = 24
  for (const r of rows) {
    let x = (width - length(r)) / 2
    for (const n of r) { const c = cards.get(n.id)!; Object.assign(c, { x, y }); x += c.w + GAP }
    y += Math.max(...r.map((n) => cards.get(n.id)!.h)) + BETWEEN
  }
  const middle = (id: string) => cards.get(id)!.x + cards.get(id)!.w / 2
  for (const c of cards.values()) {
    const far = (p: Plug) => middle(p.edge.a.node === c.id ? p.edge.b.node : p.edge.a.node)
    for (const [plugs, step] of [[c.ups, UP], [c.downs, DOWN]] as const) {
      // In the order of what they lead to, so that cables cross less
      plugs.sort((a, b) => far(a) - far(b) || (a.port?.name ?? '').localeCompare(b.port?.name ?? '', undefined, { numeric: true }))
      plugs.forEach((p, i) => { p.x = c.x + c.w / 2 + (i - (plugs.length - 1) / 2) * step })
    }
  }
  const wires = edges.map((edge): Wire => {
    const [a, b] = [cards.get(edge.a.node)!, cards.get(edge.b.node)!]
    const spot = (c: Card) => {
      const up = c.ups.find((p) => p.edge === edge)
      return up ? { x: up.x, y: c.y } : { x: c.downs.find((p) => p.edge === edge)!.x, y: c.y + c.h }
    }
    const level = tier.get(a.id) === tier.get(b.id)
    // Always drawn from the upper one down
    return tier.get(a.id)! <= tier.get(b.id)! ? { edge, from: spot(a), to: spot(b), level } : { edge, from: spot(b), to: spot(a), level }
  })
  return { cards: [...cards.values()], wires, width, height: Math.max(0, y - BETWEEN + (wires.some((w) => w.level) ? 100 : 40)) }
}

export interface Way { key: string; from: string; port: Port | null; to: string; far: Port | null; other: string; edge?: Edge; out: number | null; in: number | null
  /** The port, or the one at the other end, is the uplink of its switch. */
  up: boolean; farUp: boolean }

/** The cables as a list, port by port. With `id`: every port of that device, also those without a cable. */
export function ways(graph: Graph, id: string | null): Way[] {
  const name = (n: string) => graph.nodes.get(n)?.name ?? ''
  const read = (e: Edge, turn: boolean): Way => {
    const [a, b] = turn ? [e.b, e.a] : [e.a, e.b]
    const y = (n: string) => graph.nodes.get(n)?.y ?? 0
    const lead = (here: typeof a, far: typeof a) => ['switch', 'ap'].includes(graph.nodes.get(here.node)?.kind ?? '') && (y(far.node) > y(here.node) || !!here.port?.uplink)
    return { up: lead(a, b), farUp: lead(b, a), key: e.id, from: name(a.node), port: a.port, to: name(b.node), far: b.port, other: b.node, edge: e, out: turn ? e.back : e.there, in: turn ? e.there : e.back }
  }
  const sort = (list: Way[]) => list.sort((a, b) => a.from.localeCompare(b.from, undefined, { numeric: true }) || (a.port?.name ?? '').localeCompare(b.port?.name ?? '', undefined, { numeric: true }))
  const upper = (e: Edge) => (graph.nodes.get(e.a.node)?.y ?? 0) >= (graph.nodes.get(e.b.node)?.y ?? 0)
  if (!id) return sort(graph.edges.filter((e) => ![e.a, e.b].some((x) => graph.nodes.get(x.node)?.seen || !GEAR.includes(graph.nodes.get(x.node)?.kind ?? ''))).map((e) => read(e, !upper(e))))
  const mine = graph.edges.filter((e) => e.a.node === id || e.b.node === id).map((e) => read(e, e.b.node === id))
  const used = new Set(mine.map((w) => w.port?.id))
  const free = (graph.nodes.get(id)?.ports ?? []).filter((p) => !used.has(p.id)).map((p): Way => ({ key: p.id, from: name(id), port: p, to: '', far: null, other: '', out: null, in: null, up: p.uplink, farUp: false }))
  return sort([...mine, ...free])
}
