// The network gear in layers, for the 3D view: internet, firewalls, core, access.
import type { Subnet, TreeNode } from './api'
import type { buildGraph } from './graph'
import { lanes, type Lane } from './lanes'
import type { Kind, Lab } from './model'

export interface Box { id: string; name: string; kind: Kind; note: string; tier: number }
/** All cables between two devices as one line, seen from the upper one. Null: not measured. */
export interface Line { id: string; from: string; to: string; cables: number; told?: boolean; down: number | null; up: number | null; nets: Set<string> }
/** `at` is where its line starts; `drawn`: known, not guessed. */
export interface Zone extends Lane { at: string[]; drawn: boolean }
type Graph = ReturnType<typeof buildGraph>

export const LOOSE = 99
const GEAR: Kind[] = ['internet', 'router', 'switch', 'ap']

/** The network in layers, the way large companies draw theirs: internet, firewalls, core, access, and the VLANs at the bottom. */
export function layers(lab: Lab, graph: Graph, roots: TreeNode[], subnets: Subnet[], isUp: (device: string, port: string) => boolean) {
  const boxes: Box[] = []
  const walk = (n: TreeNode, switches: number) => {
    const device = lab.devices.find((d) => d.id === n.id)
    if (device && GEAR.includes(n.kind)) {
      const tier = n.kind === 'internet' ? 0 : n.kind === 'router' ? 1 : n.kind === 'ap' ? Math.max(3, 2 + switches) + 0.5 : 2 + switches
      boxes.push({ id: n.id, name: n.name, kind: n.kind, note: n.ip, tier })
    }
    const order = (c: TreeNode) => (lab.pairs.some((p) => p.standby === c.id) ? 1 : 0)
    const below = [...n.children].sort((a, b) => order(a) - order(b) || a.name.localeCompare(b.name, undefined, { numeric: true }))
    below.forEach((c) => walk(c, switches + Number(n.kind === 'switch')))
  }
  roots.forEach((r) => walk(r, 0))
  // Beside the one that works, whichever was mapped first
  boxes.sort((a, b) => a.tier - b.tier || Number(lab.pairs.some((p) => p.standby === a.id)) - Number(lab.pairs.some((p) => p.standby === b.id)))
  const box = new Map(boxes.map((b) => [b.id, b]))

  const lines = new Map<string, Line>()
  const line = (a: string, b: string) => {
    const [from, to] = box.get(a)!.tier <= box.get(b)!.tier ? [a, b] : [b, a]
    const id = `${from} ${to}`
    if (!lines.has(id)) lines.set(id, { id, from, to, cables: 0, down: null, up: null, nets: new Set() })
    return lines.get(id)!
  }
  const add = (a: number | null, b: number | null) => (a === null ? b : b === null ? a : a + b)
  for (const e of graph.edges) {
    if (!box.has(e.a.node) || !box.has(e.b.node)) continue
    const l = lines.get(`${e.b.node} ${e.a.node}`) ?? line(e.a.node, e.b.node)
    const [down, up] = l.from === e.a.node ? [e.there, e.back] : [e.back, e.there]
    Object.assign(l, { cables: l.cables + Number(!e.guess), told: l.told || e.guess, down: add(l.down, down), up: add(l.up, up) })
    for (const { node, port } of [e.a, e.b]) if (box.get(node)!.kind === 'switch') for (const id of [port?.untagged, ...(port?.tagged ?? [])]) if (id) l.nets.add(id)
  }
  // Known to be connected, though no cable is drawn
  const joined = (n: TreeNode) => n.children.forEach((c) => {
    if (box.has(n.id) && box.has(c.id) && !lines.has(`${n.id} ${c.id}`) && !lines.has(`${c.id} ${n.id}`)) line(n.id, c.id)
    joined(c)
  })
  roots.forEach(joined)

  // Without a cable nobody can tell whether it is a core or an access switch
  const joinedUp = new Set([...lines.values()].flatMap((l) => [l.from, l.to]))
  if (boxes.length > 1) for (const b of boxes) if ((b.kind === 'switch' || b.kind === 'ap') && !joinedUp.has(b.id)) b.tier = LOOSE

  // Below a firewall with one switch under it, everything goes through that switch
  const under = (id: string) => {
    if (box.get(id)?.kind !== 'router') return id
    const below = [...lines.values()].filter((l) => l.from === id && box.get(l.to)!.kind === 'switch')
    return below.length === 1 ? below[0].to : id
  }
  const zones = lanes(lab, subnets).map((l): Zone => {
    const busy = l.net && !l.net.source ? lab.devices.filter((d) => box.has(d.id) && d.kind === 'switch' && d.ports.some((p) => p.mode === 'access' && p.untagged === l.net!.id && isUp(d.id, p.id))) : []
    return { ...l, at: busy.length ? busy.map((d) => d.id) : l.from && box.has(l.from.id) ? [under(l.from.id)] : [], drawn: busy.length > 0 || !!l.net?.source }
  })
  return { boxes, lines: [...lines.values()], zones }
}
