import { useEffect, useMemo, useRef, useState } from 'react'
import type { Host, Subnet, TreeNode } from './api'
import { buildGraph, mbit, waiting } from './graph'
import { KindIcon } from './icons'
import { inSubnet, type Kind, type Lab, type Network } from './model'
import { useStore } from './store'

export interface Box { id: string; name: string; kind: Kind; note: string; tier: number }
/** All cables between two devices as one line, seen from the upper one. Null: not measured. */
export interface Line { id: string; from: string; to: string; cables: number; down: number | null; up: number | null; nets: Set<string> }
export interface Zone { id: string; net?: Network; vlan: number | null; name: string; subnets: Subnet[]; online: number; at: string[]; sure: boolean }
type Graph = ReturnType<typeof buildGraph>

export const LOOSE = 99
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

  // Without a cable nobody can tell whether it is a core or an access switch
  const joinedUp = new Set([...lines.values()].flatMap((l) => [l.from, l.to]))
  if (boxes.length > 1) for (const b of boxes) if ((b.kind === 'switch' || b.kind === 'ap') && !joinedUp.has(b.id)) b.tier = LOOSE

  const online = (list: Subnet[]) => list.reduce((sum, s) => sum + hosts.filter((h) => inSubnet(h.ip, s.cidr) && (s.scanned === null || h.last_seen >= s.scanned)).length, 0)
  const routerOf = (list: Subnet[]) => {
    const d = lab.devices.find((x) => box.has(x.id) && list.some((s) => s.gateway && (s.gateway === x.ip || x.addresses.includes(s.gateway)))) ?? lab.devices.find((x) => x.kind === 'router' && box.has(x.id))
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

const W = 204, H = 78, GAP = 26, ZW = 204, ZH = 112, SIDE = 104
const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)
const short = (v: number | null) => (v === null ? '–' : mbit(v).replace(' Mbit/s', ''))

export function Infra({ roots, subnets, hosts }: { roots: TreeNode[]; subnets: Subnet[]; hosts: Host[] }) {
  const { lab, syncs, pairs, statuses, lit, toggleLit, find } = useStore()
  const { boxes, lines, zones } = useMemo(() => layers(lab, buildGraph(lab, syncs), roots, subnets, hosts, (device, id) => {
    const p = lab.devices.find((d) => d.id === device)?.ports.find((x) => x.id === id)
    return !!p && p.ifindex !== null && !!syncs[device]?.up[p.ifindex]
  }), [lab, syncs, roots, subnets, hosts])
  // On a narrow screen, begin in the middle: that is where the internet and the firewall are
  const frame = useRef<HTMLDivElement>(null)
  const [room, setRoom] = useState(0)
  const empty = !boxes.length && !zones.length
  useEffect(() => {
    if (!frame.current) return
    const watch = new ResizeObserver(([e]) => setRoom(e.contentRect.width))
    watch.observe(frame.current)
    return () => watch.disconnect()
  }, [empty])
  const perRow = Math.min(7, Math.max(3, Math.floor((room - SIDE) / (W + GAP))))
  useEffect(() => { const f = frame.current; if (f) f.scrollLeft = (f.scrollWidth + SIDE - f.clientWidth) / 2 }, [boxes.length, zones.length, room])
  if (empty) return null

  const tiers = [...new Set(boxes.map((b) => b.tier))].sort((a, b) => a - b)
  const rows = tiers.map((t) => boxes.filter((b) => b.tier === t))
  const widest = Math.max(3, ...[...rows, zones].map((r) => Math.min(r.length, perRow)))
  const width = SIDE + widest * (W + GAP)
  const mid = SIDE + (width - SIDE) / 2
  const at = new Map<string, { x: number; y: number }>()
  // Long rows go on below: nobody can read twenty boxes next to each other
  const lay = (ids: string[], top: number, step: number) => ids.forEach((id, i) => {
    const count = Math.min(perRow, ids.length - Math.floor(i / perRow) * perRow)
    at.set(id, { x: mid + (i % perRow - (count - 1) / 2) * (W + GAP), y: top + Math.floor(i / perRow) * step })
  })
  // Switches without a known place are small: there is little to tell about them
  const LH = 44
  let y = 24
  const bands = rows.map((r, i) => {
    const tall = tiers[i] === LOOSE ? LH : H
    const top = y, all = Math.ceil(r.length / perRow) * (tall + 14) - 14
    lay(r.map((b) => b.id), top, tall + 14)
    y += all + 74
    return { top, all, tall }
  })
  const zoneTop = y
  // Many LANs that hang on the firewall as far as is known: one line to all of them, not a tangle
  const guessed = zones.filter((z) => !z.sure && z.at.length)
  const bus = guessed.length > 5 ? guessed[0].at[0] : null
  const zoneStep = ZH + (bus ? 34 : 16)
  lay(zones.map((z) => `zone ${z.id}`), zoneTop, zoneStep)
  const height = zoneTop + Math.ceil(zones.length / perRow) * zoneStep + 8
  const titles: Record<number, string> = { 0: 'Internet', 1: 'Firewall', 2: 'Core', 3: 'Access', [LOOSE]: 'Switches' }
  const idle = waiting(lab, pairs, null)
  const working = new Set(lab.pairs.map((p) => pairs[p.id]?.active ?? p.primary))
  const chosen = zones.some((z) => z.net?.id === lit) ? lit : null
  const device = new Map(lab.devices.map((d) => [d.id, d]))
  const curve = (a: { x: number; y: number }, b: { x: number; y: number }) => {
    if (a.y === b.y) return `M${a.x} ${a.y + H} C${a.x} ${a.y + H + 40} ${b.x} ${b.y + H + 40} ${b.x} ${b.y + H}`
    const m = (a.y + H + b.y) / 2
    return `M${a.x} ${a.y + H} C${a.x} ${m} ${b.x} ${m} ${b.x} ${b.y}`
  }
  const most = Math.max(1, ...zones.map((z) => z.online))

  return (
    <div className="infra" ref={frame}>
      <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="group" aria-label="The network in layers">
        {rows.map((_, i) => (
          <g key={tiers[i]}>
            <text className="infra-tier" x={4} y={bands[i].top + bands[i].tall / 2 + (tiers[i] === LOOSE ? -2 : 5)}>{titles[tiers[i]] ?? 'Access'}</text>
            {tiers[i] === LOOSE && <text className="infra-note" x={4} y={bands[i].top + bands[i].tall / 2 + 16}>not placed yet</text>}
            <path className="infra-shelf" d={`M4 ${bands[i].top + bands[i].all + 20}H${width - 4}`} />
          </g>
        ))}
        {zones.length > 0 && <text className="infra-tier" x={4} y={zoneTop + ZH / 2 + 5}>LANs</text>}

        {bus && (() => {
          const from = at.get(bus)!
          const ends = guessed.map((z) => at.get(`zone ${z.id}`)!)
          const tops = [...new Set(ends.map((e) => e.y))]
          return <path className="infra-bus" opacity={chosen ? 0.15 : 1} d={`M${from.x} ${from.y + H}V${tops[tops.length - 1] - 18}${tops.map((t) => {
            const xs = [from.x, ...ends.filter((e) => e.y === t).map((e) => e.x)]
            return `M${Math.min(...xs)} ${t - 18}H${Math.max(...xs)}`
          }).join('')}${ends.map((e) => `M${e.x} ${e.y - 18}V${e.y}`).join('')}`} />
        })()}
        {zones.flatMap((z) => (z.sure || !bus ? z.at : []).map((id) => (
          <path key={`${z.id} ${id}`} d={curve(at.get(id)!, at.get(`zone ${z.id}`)!)} fill="none" style={{ stroke: z.net?.color ?? 'var(--edge)' }} strokeWidth={2} strokeDasharray={z.sure ? undefined : '2 6'} strokeLinecap="round"
            opacity={chosen ? (chosen === z.net?.id ? 1 : 0.08) : 0.55} />
        )))}
        {lines.map((l) => {
          const path = curve(at.get(l.from)!, at.get(l.to)!)
          const total = (l.down ?? 0) + (l.up ?? 0)
          const on = !chosen || l.nets.has(chosen)
          const off = idle.has(l.from) || idle.has(l.to)
          const color = chosen && on ? zones.find((z) => z.net?.id === chosen)!.net!.color : 'var(--flow)'
          const time = `${Math.max(0.45, 2 - Math.log10(1 + total) * 0.6)}s`
          return (
            <g key={l.id} opacity={on ? 1 : 0.12}>
              <path d={path} fill="none" className="infra-cable" strokeWidth={l.cables > 1 ? 9 : 6} strokeDasharray={off || !l.cables ? '3 8' : undefined} strokeLinecap="round" />
              {total > 0.05 && !off && <>
                <path d={path} fill="none" className="infra-glow" style={{ stroke: color }} />
                <path d={path} fill="none" className={`infra-data ${(l.up ?? 0) > (l.down ?? 0) ? 'up' : ''}`} style={{ stroke: color, animationDuration: time }} />
              </>}
            </g>
          )
        })}

        {boxes.map((b) => {
          const p = at.get(b.id)!
          const loose = b.tier === LOOSE
          const state = idle.has(b.id) ? 'Standby' : working.has(b.id) ? 'Active' : ''
          const up = statuses[b.id]?.up
          const ports = b.kind === 'switch' ? device.get(b.id)!.ports.filter((x) => x.type !== 'wifi') : []
          const lights = syncs[b.id]?.up
          const lans = zones.filter((z) => z.subnets.some((x) => x.gateway && [device.get(b.id)!.ip, ...device.get(b.id)!.addresses].includes(x.gateway))).length
          const note = [state, !b.name.includes(b.note) && b.note, b.kind === 'router' && lans > 1 && `gateway of ${lans} LANs`].filter(Boolean).join(', ')
          const tall = loose ? LH : H
          const real = !loose && !!lights && ports.length > 0
          const nameY = real ? 22 : note ? tall / 2 - 3 : tall / 2 + 5
          return (
            <g key={b.id} className={`infra-box ${b.kind}`} transform={`translate(${p.x - W / 2}, ${p.y})`} role="button" tabIndex={0} aria-label={`${b.name}, show in the diagram`}
              onClick={() => find(b.id)} onKeyDown={(e) => { if (e.key === 'Enter') find(b.id) }}>
              <title>{b.name}</title>
              <rect width={W} height={tall} rx={10} />
              <g className="infra-icon" transform={`translate(12, ${real ? 11 : tall / 2 - 10})`}><KindIcon kind={b.kind} size={20} /></g>
              <text className="infra-name" x={42} y={nameY}>{cut(b.name, 19)}</text>
              {note && <text className="infra-note" x={42} y={nameY + 17}>{cut(note[0].toUpperCase() + note.slice(1), 26)}</text>}
              {up !== undefined && <circle className={up ? 'infra-up' : 'infra-down'} cx={W - 14} cy={14} r={4}><title>{up ? 'Answers' : "Doesn't answer"}</title></circle>}
              {/* The front of the real switch: which ports have a link, in the colour of their VLAN */}
              {real && ports.slice(0, 52).map((x, i) => {
                const link = x.ifindex !== null && lights[x.ifindex]
                const net = x.mode === 'access' ? lab.networks.find((n) => n.id === x.untagged)?.color : 'var(--trunk)'
                return <rect key={x.id} className="infra-port" x={12 + Math.floor(i / 2) * 7} y={50 + (i % 2) * 8} width={5} height={6} rx={1} style={link ? { fill: net ?? 'var(--up)' } : undefined} />
              })}
            </g>
          )
        })}
        {lines.map((l) => {
          if (l.down === null && l.up === null && l.cables < 2) return null
          const [a, b] = [at.get(l.from)!, at.get(l.to)!]
          const known = l.down !== null || l.up !== null
          return (
            <g key={l.id} transform={`translate(${a.x + (b.x - a.x) * 0.86}, ${a.y === b.y ? a.y + H + 28 : b.y - 24})`} opacity={!chosen || l.nets.has(chosen) ? 1 : 0.15}>
              <title>{`Down ${mbit(l.down)}, up ${mbit(l.up)}, ${l.cables} ${l.cables === 1 ? 'cable' : 'cables'}`}</title>
              <rect className="infra-label" x={-54} y={-11} width={108} height={22} rx={11} />
              <text className="infra-speed" textAnchor="middle" y={4}>{known ? `↓ ${short(l.down)}   ↑ ${short(l.up)}` : `${l.cables} cables`}</text>
            </g>
          )
        })}

        {zones.map((z) => {
          const p = at.get(`zone ${z.id}`)!
          const color = z.net?.color ?? 'var(--neutral)'
          const press = z.net ? () => toggleLit(z.net!.id) : undefined
          const first = z.subnets[0]
          return (
            <g key={z.id} className="infra-zone" transform={`translate(${p.x - ZW / 2}, ${p.y})`} opacity={chosen && chosen !== z.net?.id ? 0.35 : 1}
              {...(press && { role: 'button', tabIndex: 0, 'aria-pressed': chosen === z.net!.id, onClick: press, onKeyDown: (e: React.KeyboardEvent) => { if (e.key === 'Enter') press() } })}
              aria-label={`${z.vlan ? `VLAN ${z.vlan}` : 'Subnet'} ${z.name || first?.cidr || ''}`}>
              <title>{z.name || first?.cidr}</title>
              <rect width={ZW} height={ZH} rx={10} />
              <rect className="infra-tint" width={ZW} height={ZH} rx={10} style={{ fill: color }} />
              <text className="infra-name" x={14} y={25}>{cut(z.vlan ? (z.name && z.name !== `VLAN ${z.vlan}` ? z.name : `VLAN ${z.vlan}`) : z.name || first?.cidr || 'LAN', z.vlan ? 15 : 22)}</text>
              {z.vlan && <><rect x={ZW - 48} y={11} width={36} height={19} rx={5} style={{ fill: color }} /><text className="infra-id" x={ZW - 30} y={25} textAnchor="middle">{z.vlan}</text></>}
              <text className="infra-note" x={14} y={44}>{!z.vlan && !z.name ? 'VLAN not known' : first ? first.cidr + (z.subnets.length > 1 ? ` +${z.subnets.length - 1}` : '') : 'Subnet not known'}</text>
              {first?.gateway && <text className="infra-note" x={14} y={62}>Gateway {first.gateway}</text>}
              {first && <>
                <text className="infra-count" x={14} y={90}>{z.online}<tspan className="infra-note" dx={5}>online</tspan></text>
                <rect className="infra-track" x={14} y={99} width={ZW - 28} height={4} rx={2} />
                <rect x={14} y={99} width={Math.max(z.online ? 4 : 0, (ZW - 28) * z.online / most)} height={4} rx={2} style={{ fill: color }} />
              </>}
            </g>
          )
        })}
      </svg>
    </div>
  )
}
