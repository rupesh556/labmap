import { useEffect, useMemo, useRef, useState } from 'react'
import type { Subnet, TreeNode } from './api'
import { buildGraph, mbit, waiting } from './graph'
import { KindIcon } from './icons'
import type { Kind, Lab } from './model'
import { useStore } from './store'
import { lanes, lanesOn, type Lane } from './lanes'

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

const W = 204, H = 78, GAP = 26, ZW = 204, ZH = 84, SIDE = 104
const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)
const short = (v: number | null) => (v === null ? '–' : mbit(v).replace(' Mbit/s', ''))

export function Infra({ roots, subnets, vlans, picked, onPick }: { roots: TreeNode[]; subnets: Subnet[]; vlans: boolean; picked: string | null; onPick: (id: string) => void }) {
  const { lab, syncs, pairs, lit, toggleLit } = useStore()
  const { boxes, lines, zones: all } = useMemo(() => layers(lab, buildGraph(lab, syncs), roots, subnets, (device, id) => {
    const p = lab.devices.find((d) => d.id === device)?.ports.find((x) => x.id === id)
    return !!p && p.ifindex !== null && !!syncs[device]?.up[p.ifindex]
  }), [lab, syncs, roots, subnets])
  const zones = vlans ? all : []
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

  // What ends at one of the lowest switches stands right below it, in columns
  const parents = new Set(lines.map((l) => l.from))
  const lowest = Math.max(...boxes.filter((b) => b.kind === 'switch' && b.tier !== LOOSE && parents.has(b.id)).map((b) => b.tier))
  const over = new Map<string, string>()
  for (const b of boxes) {
    const ups = lines.filter((l) => l.to === b.id)
    if (!parents.has(b.id) && ups.length === 1 && b.tier > lowest && boxes.some((x) => x.id === ups[0].from && x.kind === 'switch' && x.tier === lowest)) over.set(b.id, ups[0].from)
  }
  if (over.size <= perRow) over.clear() // one row shows them best
  const heads = boxes.filter((b) => b.tier === lowest)
  const below = (id: string) => boxes.filter((b) => over.get(b.id) === id)
  let deep = 6
  const cols = (id: string) => Math.max(1, Math.ceil(below(id).length / deep))
  const across = () => heads.reduce((sum, b) => sum + cols(b.id), 0)
  while (over.size && across() > perRow && deep < 30) deep++
  const GT = [...over.keys()].some((id) => syncs[id]?.read) ? H : 44

  const tiers = [...new Set(boxes.filter((b) => !over.has(b.id)).map((b) => b.tier))].sort((a, b) => a - b)
  const rows = tiers.map((t) => boxes.filter((b) => b.tier === t && !over.has(b.id)))
  const widest = Math.max(3, ...[...rows, zones].map((r) => Math.min(r.length, perRow)), over.size ? across() : 0)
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
  let under: { top: number; all: number } | null = null
  const bands = rows.map((r, i) => {
    const tall = tiers[i] === LOOSE ? LH : H
    const top = y, all = Math.ceil(r.length / perRow) * (tall + 14) - 14
    lay(r.map((b) => b.id), top, tall + 14)
    y += all + 74
    if (over.size && tiers[i] === lowest) {
      y = top + H + 48
      let x = mid - (across() * (W + GAP)) / 2, most = 0
      for (const h of r) {
        const mine = below(h.id), wide = cols(h.id), each = Math.ceil(mine.length / wide)
        at.set(h.id, { x: x + (wide * (W + GAP)) / 2, y: top })
        mine.forEach((b, k) => at.set(b.id, { x: x + (Math.floor(k / each) + 0.5) * (W + GAP), y: y + (k % each) * (GT + 16) }))
        x += wide * (W + GAP)
        most = Math.max(most, each)
      }
      under = { top: y, all: most * (GT + 16) - 16 }
      y += under.all + 74
      return { top, all: H, tall }
    }
    return { top, all, tall }
  })
  const zoneTop = y
  // Many LANs that hang on the firewall as far as is known: one line to all of them, not a tangle
  const guessed = zones.filter((z) => !z.drawn && z.at.length)
  const bus = guessed.length > 5 ? [...new Set(guessed.map((z) => z.at[0]))].sort((a, b) => guessed.filter((z) => z.at[0] === b).length - guessed.filter((z) => z.at[0] === a).length)[0] : null
  const onBus = (z: Zone) => !!bus && !z.drawn && z.at[0] === bus
  const zoneStep = ZH + (bus ? 34 : 16)
  lay(zones.map((z) => `zone ${z.id}`), zoneTop, zoneStep)
  const height = zones.length ? zoneTop + Math.ceil(zones.length / perRow) * zoneStep + 8 : zoneTop - 50
  const deepest = Math.max(...boxes.filter((b) => b.tier !== LOOSE && b.tier % 1 === 0).map((b) => b.tier))
  const group = under as { top: number; all: number } | null
  const ending = boxes.filter((b) => over.has(b.id))
  const titles: Record<number, string> = { 0: 'Internet', 1: 'Firewall', 2: 'Core', 3: deepest > 3 ? 'Distribution' : 'Access', [LOOSE]: 'Switches' }
  const idle = waiting(lab, pairs, null)
  const working = new Set(lab.pairs.map((p) => pairs[p.id]?.active ?? p.primary))
  const chosen = zones.some((z) => z.net?.id === lit) ? lit : null
  const device = new Map(lab.devices.map((d) => [d.id, d]))
  /** Beside the column, and into the box from the left. */
  const elbow = (a: { x: number; y: number }, b: { x: number; y: number }) => `M${a.x} ${a.y + H}V${a.y + H + 24}H${b.x - W / 2 - 13}V${b.y + GT / 2}H${b.x - W / 2}`
  const curve = (a: { x: number; y: number }, b: { x: number; y: number }) => {
    if (a.y === b.y) return `M${a.x} ${a.y + H} C${a.x} ${a.y + H + 40} ${b.x} ${b.y + H + 40} ${b.x} ${b.y + H}`
    const m = (a.y + H + b.y) / 2
    return `M${a.x} ${a.y + H} C${a.x} ${m} ${b.x} ${m} ${b.x} ${b.y}`
  }

  return (
    <div className="infra" ref={frame}>
      <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="group" aria-label="The network in layers">
        {rows.map((_, i) => (
          <g key={tiers[i]}>
            <text className="infra-tier" x={4} y={bands[i].top + bands[i].tall / 2 + (tiers[i] === LOOSE ? -2 : 5)}>{tiers[i] % 1 ? 'Access points' : titles[tiers[i]] ?? 'Access'}</text>
            {tiers[i] === LOOSE && <text className="infra-note" x={4} y={bands[i].top + bands[i].tall / 2 + 16}>not placed yet</text>}
            {!(group && tiers[i] === lowest) && (i < rows.length - 1 || zones.length > 0) && <path className="infra-shelf" d={`M4 ${bands[i].top + bands[i].all + 20}H${width - 4}`} />}
          </g>
        ))}
        {group && <text className="infra-tier" x={4} y={group.top + GT / 2 + 5}>{ending.every((b) => b.kind === 'ap') ? 'Access points' : 'Access'}</text>}
        {group && zones.length > 0 && <path className="infra-shelf" d={`M4 ${group.top + group.all + 20}H${width - 4}`} />}
        {zones.length > 0 && <text className="infra-tier" x={4} y={zoneTop + ZH / 2 + 5}>VLANs</text>}

        {bus && (() => {
          const from = at.get(bus)!
          const ends = guessed.filter(onBus).map((z) => at.get(`zone ${z.id}`)!)
          const tops = [...new Set(ends.map((e) => e.y))]
          return <path className="infra-bus" opacity={chosen ? 0.15 : 1} d={`M${from.x} ${from.y + H}V${tops[tops.length - 1] - 18}${tops.map((t) => {
            const xs = [from.x, ...ends.filter((e) => e.y === t).map((e) => e.x)]
            return `M${Math.min(...xs)} ${t - 18}H${Math.max(...xs)}`
          }).join('')}${ends.map((e) => `M${e.x} ${e.y - 18}V${e.y}`).join('')}`} />
        })()}
        {zones.flatMap((z) => (onBus(z) ? [] : z.at).map((id) => (
          <path key={`${z.id} ${id}`} d={curve(at.get(id)!, at.get(`zone ${z.id}`)!)} fill="none" style={{ stroke: z.net?.color ?? 'var(--edge)' }} strokeWidth={2} strokeDasharray={z.drawn ? undefined : '2 6'} strokeLinecap="round"
            opacity={chosen ? (chosen === z.net?.id ? 1 : 0.08) : 0.55} />
        )))}
        {lines.map((l) => {
          const stands = over.has(l.to)
          const path = (stands ? elbow : curve)(at.get(l.from)!, at.get(l.to)!)
          const total = (l.down ?? 0) + (l.up ?? 0)
          const on = !chosen || l.nets.has(chosen)
          const off = idle.has(l.from) || idle.has(l.to)
          const color = chosen && on ? zones.find((z) => z.net?.id === chosen)!.net!.color : 'var(--flow)'
          const time = `${Math.max(0.45, 2 - Math.log10(1 + total) * 0.6)}s`
          return (
            <g key={l.id} opacity={on ? 1 : 0.12}>
              <path d={path} fill="none" className="infra-cable" strokeWidth={stands ? 3 : l.cables > 1 ? 9 : 6} strokeDasharray={off || (!l.cables && !l.told) ? '3 8' : undefined} strokeLinecap="round" />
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
          const ports = b.kind === 'switch' ? device.get(b.id)!.ports.filter((x) => x.type !== 'wifi') : []
          const lights = syncs[b.id]?.up
          const lans = b.kind === 'router' ? lanesOn(lab, all, b.id).length : 0
          const note = [state, lans > 0 ? !idle.has(b.id) && `${lans} ${lans === 1 ? 'VLAN' : 'VLANs'}` : !b.name.includes(b.note) && b.note].filter(Boolean).join(', ')
          const tall = loose ? LH : over.has(b.id) ? GT : H
          const real = tall === H && !!lights && ports.length > 0
          const nameY = real ? 22 : note ? tall / 2 - 3 : tall / 2 + 5
          return (
            <g key={b.id} className={`infra-box ${b.kind}`} transform={`translate(${p.x - W / 2}, ${p.y})`} role="button" tabIndex={0} aria-label={`${b.name}, show its VLANs`}
              aria-pressed={picked === b.id} onClick={() => onPick(b.id)} onKeyDown={(e) => { if (e.key === 'Enter') onPick(b.id) }}>
              <title>{b.name}</title>
              <rect width={W} height={tall} rx={10} />
              <g className="infra-icon" transform={`translate(12, ${real ? 11 : tall / 2 - 10})`}><KindIcon kind={b.kind} size={20} /></g>
              <text className="infra-name" x={42} y={nameY}>{cut(b.name, 19)}</text>
              {note && <text className="infra-note" x={42} y={nameY + 17}>{cut(note[0].toUpperCase() + note.slice(1), 26)}</text>}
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
            <g key={l.id} transform={over.has(l.to) ? `translate(${b.x + W / 2 - 56}, ${b.y + GT + 3})` : `translate(${a.x + (b.x - a.x) * 0.86}, ${a.y === b.y ? a.y + H + 28 : b.y - 24})`} opacity={!chosen || l.nets.has(chosen) ? 1 : 0.15}>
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
          return (
            <g key={z.id} className="infra-zone" transform={`translate(${p.x - ZW / 2}, ${p.y})`} opacity={chosen && chosen !== z.net?.id ? 0.35 : 1}
              {...(press && { role: 'button', tabIndex: 0, 'aria-pressed': chosen === z.net!.id, onClick: press, onKeyDown: (e: React.KeyboardEvent) => { if (e.key === 'Enter') press() } })}
              aria-label={`${z.vlan ? `VLAN ${z.vlan}` : 'Subnet'} ${z.name || z.cidr}`}>
              <title>{z.name || z.cidr}</title>
              <rect width={ZW} height={ZH} rx={10} />
              <rect className="infra-tint" width={ZW} height={ZH} rx={10} style={{ fill: color }} />
              <text className="infra-name" x={14} y={25}>{cut(z.vlan ? (z.name && z.name !== `VLAN ${z.vlan}` ? z.name : `VLAN ${z.vlan}`) : z.name || z.cidr || 'LAN', z.vlan ? 15 : 22)}</text>
              {z.vlan && <><rect x={ZW - 48} y={11} width={36} height={19} rx={5} style={{ fill: color }} /><text className="infra-id" x={ZW - 30} y={25} textAnchor="middle">{z.vlan}</text></>}
              <text className="infra-note" x={14} y={45}>{!z.vlan && !z.name ? 'VLAN not known' : z.cidr || 'Subnet not known'}</text>
              {z.from && <text className="infra-note" x={14} y={65}>{cut(`From ${z.from.name}${z.port ? `, port ${z.port}` : ''}`, 29)}</text>}
            </g>
          )
        })}
      </svg>
    </div>
  )
}
