import { useEffect, useMemo, useRef } from 'react'
import type { Host, Subnet, TreeNode } from './api'
import { buildGraph, mbit, waiting } from './graph'
import { inSubnet, type Kind, type Lab, type Network } from './model'
import { useStore } from './store'

export interface Box { id: string; name: string; kind: Kind; note: string; tier: number }
/** All cables between two devices as one line, seen from the upper one. Null: not measured. */
export interface Line { id: string; from: string; to: string; cables: number; down: number | null; up: number | null; nets: Set<string> }
export interface Zone { id: string; net?: Network; vlan: number | null; name: string; subnets: Subnet[]; online: number; at: string[]; sure: boolean }
type Graph = ReturnType<typeof buildGraph>

const GEAR: Kind[] = ['internet', 'router', 'switch', 'ap']

/** The network in layers, the way large companies draw theirs: internet, firewalls, core, access, and the VLANs at the bottom. */
export function layers(lab: Lab, graph: Graph, roots: TreeNode[], subnets: Subnet[], hosts: Host[], isUp: (device: string, port: string) => boolean) {
  const boxes: Box[] = []
  const walk = (n: TreeNode, switches: number) => {
    const device = lab.devices.find((d) => d.id === n.id)
    if (device && GEAR.includes(n.kind)) {
      const tier = n.kind === 'internet' ? 0 : n.kind === 'router' ? 1 : n.kind === 'ap' ? Math.max(3, 2 + switches) : 2 + switches
      boxes.push({ id: n.id, name: n.name, kind: n.kind, note: n.ip, tier })
    }
    n.children.forEach((c) => walk(c, switches + Number(n.kind === 'switch')))
  }
  roots.forEach((r) => walk(r, 0))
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
    Object.assign(l, { cables: l.cables + 1, down: add(l.down, down), up: add(l.up, up) })
    for (const { node, port } of [e.a, e.b]) if (box.get(node)!.kind === 'switch') for (const id of [port?.untagged, ...(port?.tagged ?? [])]) if (id) l.nets.add(id)
  }
  // Known to be connected, though no cable is drawn
  const joined = (n: TreeNode) => n.children.forEach((c) => {
    if (box.has(n.id) && box.has(c.id) && !lines.has(`${n.id} ${c.id}`) && !lines.has(`${c.id} ${n.id}`)) line(n.id, c.id)
    joined(c)
  })
  roots.forEach(joined)

  const online = (list: Subnet[]) => list.reduce((sum, s) => sum + hosts.filter((h) => inSubnet(h.ip, s.cidr) && (s.scanned === null || h.last_seen >= s.scanned)).length, 0)
  const routerOf = (list: Subnet[]) => {
    const d = lab.devices.find((x) => box.has(x.id) && x.ip && list.some((s) => s.gateway === x.ip)) ?? lab.devices.find((x) => x.kind === 'router' && box.has(x.id))
    return d ? [d.id] : []
  }
  const zones: Zone[] = []
  const taken = new Set<string>()
  for (const net of lab.networks) {
    const mine = subnets.filter((s) => s.cidr === net.subnet || (net.vlan !== null && s.vlan === net.vlan))
    const holds = lab.devices.filter((d) => box.has(d.id) && d.ports.some((p) => p.mode === 'access' && p.untagged === net.id))
    const busy = holds.filter((d) => d.ports.some((p) => p.mode === 'access' && p.untagged === net.id && isUp(d.id, p.id)))
    if (!mine.length && !holds.length) continue
    mine.forEach((s) => taken.add(s.cidr))
    zones.push({ id: net.id, net, vlan: net.vlan, name: net.name, subnets: mine, online: online(mine), at: busy.length ? busy.map((d) => d.id) : routerOf(mine), sure: busy.length > 0 })
  }
  for (const s of subnets) if (!taken.has(s.cidr)) zones.push({ id: s.cidr, vlan: s.vlan, name: s.name, subnets: [s], online: online([s]), at: routerOf([s]), sure: false })
  zones.sort((a, b) => (a.vlan ?? 5000) - (b.vlan ?? 5000))
  return { boxes, lines: [...lines.values()], zones }
}

const W = 176, H = 52, GAP = 34, ROW = 124, ZW = 176, ZH = 84, SIDE = 116

export function Infra({ roots, subnets, hosts }: { roots: TreeNode[]; subnets: Subnet[]; hosts: Host[] }) {
  const { lab, syncs, pairs, lit, toggleLit, find } = useStore()
  const { boxes, lines, zones } = useMemo(() => layers(lab, buildGraph(lab, syncs), roots, subnets, hosts, (device, id) => {
    const p = lab.devices.find((d) => d.id === device)?.ports.find((x) => x.id === id)
    return !!p && p.ifindex !== null && !!syncs[device]?.up[p.ifindex]
  }), [lab, syncs, roots, subnets, hosts])
  // On a narrow screen, begin in the middle: that is where the internet and the firewall are
  const frame = useRef<HTMLDivElement>(null)
  useEffect(() => { const f = frame.current; if (f) f.scrollLeft = (f.scrollWidth + SIDE - f.clientWidth) / 2 }, [boxes.length, zones.length])
  if (!boxes.length && !zones.length) return null

  const tiers = [...new Set(boxes.map((b) => b.tier))].sort((a, b) => a - b)
  const rows = tiers.map((t) => boxes.filter((b) => b.tier === t))
  const perRow = Math.max(5, ...rows.map((r) => r.length))
  const zoneRows = Math.ceil(zones.length / perRow)
  const width = SIDE + Math.max(...rows.map((r) => r.length), Math.min(zones.length, perRow), 3) * (W + GAP)
  const mid = SIDE + (width - SIDE) / 2
  const at = new Map<string, { x: number; y: number }>()
  rows.forEach((r, i) => r.forEach((b, k) => at.set(b.id, { x: mid + (k - (r.length - 1) / 2) * (W + GAP), y: 30 + i * ROW })))
  const zoneTop = 30 + rows.length * ROW
  zones.forEach((z, i) => {
    const count = Math.min(perRow, zones.length - Math.floor(i / perRow) * perRow)
    at.set(`zone ${z.id}`, { x: mid + (i % perRow - (count - 1) / 2) * (ZW + GAP), y: zoneTop + Math.floor(i / perRow) * (ZH + 26) })
  })
  const height = zoneTop + zoneRows * (ZH + 26) + 4
  const titles: Record<number, string> = { 0: 'Internet', 1: 'Firewall', 2: 'Core', 3: 'Access' }
  const idle = waiting(lab, pairs, null)
  const working = new Set(lab.pairs.map((p) => pairs[p.id]?.active ?? p.primary))
  const chosen = zones.some((z) => z.net?.id === lit) ? lit : null
  const curve = (a: { x: number; y: number }, b: { x: number; y: number }, h: number) => {
    if (a.y === b.y) return `M${a.x} ${a.y + h} C${a.x} ${a.y + h + 40} ${b.x} ${b.y + h + 40} ${b.x} ${b.y + h}`
    const m = (a.y + h + b.y) / 2
    return `M${a.x} ${a.y + h} C${a.x} ${m} ${b.x} ${m} ${b.x} ${b.y}`
  }
  const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)

  return (
    <div className="infra" ref={frame}>
      <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="group" aria-label="The network in layers">
        {rows.map((r, i) => <g key={tiers[i]}><rect className="infra-band" x={0} y={12 + i * ROW} width={width} height={H + 36} rx={8} />
          <text className="infra-tier" x={14} y={30 + i * ROW + H / 2 + 4}>{r.every((b) => b.kind === 'ap') ? 'Wi-Fi' : titles[tiers[i]] ?? 'Access'}</text></g>)}
        {zones.length > 0 && <text className="infra-tier" x={14} y={zoneTop + ZH / 2 + 4}>LANs</text>}
        {zones.flatMap((z) => z.at.map((id) => {
          const color = z.net?.color ?? 'var(--edge)'
          return <path key={`${z.id} ${id}`} d={curve(at.get(id)!, at.get(`zone ${z.id}`)!, H)} fill="none" style={{ stroke: color }} strokeWidth={2} strokeDasharray={z.sure ? undefined : '3 5'}
            opacity={chosen ? (chosen === z.net?.id ? 1 : 0.1) : 0.6} />
        }))}
        {lines.map((l) => {
          const [a, b] = [at.get(l.from)!, at.get(l.to)!]
          const total = (l.down ?? 0) + (l.up ?? 0)
          const on = !chosen || l.nets.has(chosen)
          const off = idle.has(l.from) || idle.has(l.to)
          const color = chosen && on ? zones.find((z) => z.net?.id === chosen)!.net!.color : 'var(--accent)'
          const path = curve(a, b, H)
          return (
            <g key={l.id} opacity={on ? 1 : 0.15}>
              <path d={path} fill="none" className="infra-cable" strokeWidth={l.cables > 1 ? 6 : 4} strokeDasharray={off || !l.cables ? '4 5' : undefined} />
              {total > 0.05 && !off && <path d={path} fill="none" className={`infra-data ${(l.up ?? 0) > (l.down ?? 0) ? 'up' : ''}`} style={{ stroke: color, animationDuration: `${Math.max(0.5, 2.2 - Math.log10(1 + total) * 0.6)}s` }} />}
            </g>
          )
        })}
        {lines.map((l) => {
          if (l.down === null && l.up === null && l.cables < 2) return null
          const [a, b] = [at.get(l.from)!, at.get(l.to)!]
          // Close to the lower end, where cables from one device have spread out
          return (
            <g key={l.id} transform={`translate(${a.x + (b.x - a.x) * 0.8}, ${a.y === b.y ? a.y + H + 26 : b.y - 25})`} opacity={!chosen || l.nets.has(chosen) ? 1 : 0.2}>
              <rect className="infra-label" x={-66} y={-10} width={132} height={20} rx={10} />
              <text className="infra-speed" textAnchor="middle" y={4}>{l.down === null && l.up === null ? `${l.cables} cables` : `↓ ${short(l.down)}  ↑ ${short(l.up)}`}</text>
              <title>{`Down ${mbit(l.down)}, up ${mbit(l.up)}, ${l.cables} ${l.cables === 1 ? 'cable' : 'cables'}`}</title>
            </g>
          )
        })}
        {boxes.map((b) => {
          const p = at.get(b.id)!
          const state = idle.has(b.id) ? 'Standby' : working.has(b.id) ? 'Active' : ''
          return (
            <g key={b.id} className={`infra-box ${b.kind}`} transform={`translate(${p.x - W / 2}, ${p.y})`} role="button" tabIndex={0} aria-label={`${b.name}, show in the diagram`}
              onClick={() => find(b.id)} onKeyDown={(e) => { if (e.key === 'Enter') find(b.id) }}>
              <title>{b.name}</title>
              <rect width={W} height={H} rx={8} />
              <text className="infra-name" x={W / 2} y={b.note || state ? 23 : 31} textAnchor="middle">{cut(b.name, 22)}</text>
              {(b.note || state) && <text className="infra-note" x={W / 2} y={40} textAnchor="middle">{[state, b.note].filter(Boolean).join(' · ')}</text>}
            </g>
          )
        })}
        {zones.map((z) => {
          const p = at.get(`zone ${z.id}`)!
          const color = z.net?.color ?? 'var(--edge)'
          const press = z.net ? () => toggleLit(z.net!.id) : undefined
          return (
            <g key={z.id} className="infra-zone" transform={`translate(${p.x - ZW / 2}, ${p.y})`} opacity={chosen && chosen !== z.net?.id ? 0.4 : 1}
              {...(press && { role: 'button', tabIndex: 0, 'aria-pressed': chosen === z.net!.id, onClick: press, onKeyDown: (e: React.KeyboardEvent) => { if (e.key === 'Enter') press() } })}
              aria-label={`${z.vlan ? `VLAN ${z.vlan}` : 'Subnet'} ${z.name}`}>
              <title>{z.name}</title>
              <rect width={ZW} height={ZH} rx={8} style={{ stroke: color }} />
              <rect width={ZW} height={5} rx={2.5} style={{ fill: color, stroke: 'none' }} />
              <text className="infra-name" x={12} y={26}>{cut(z.vlan ? `VLAN ${z.vlan}${z.name && z.name !== `VLAN ${z.vlan}` ? ` · ${z.name}` : ''}` : z.name || 'VLAN not known', 21)}</text>
              <text className="infra-note" x={12} y={47}>{z.subnets[0] ? z.subnets[0].cidr + (z.subnets.length > 1 ? ` +${z.subnets.length - 1}` : '') : 'Subnet not known'}</text>
              <text className="infra-note" x={12} y={67}>{z.subnets.length ? `${z.online} online` : ''}</text>
            </g>
          )
        })}
      </svg>
    </div>
  )
}
const short = (v: number | null) => (v === null ? '–' : mbit(v).replace(' Mbit/s', '')) + (v === null ? '' : 'M')
