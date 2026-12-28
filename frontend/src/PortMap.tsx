import { ArrowRight, ArrowUp, Cable, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { buildGraph, mbit, waiting, type Edge } from './graph'
import { KindIcon } from './icons'
import { netLabel, portVlans } from './model'
import { api, type Subnet } from './api'
import { useStore } from './store'
import { StructureButton } from './Structure'
import { VlanButton } from './Vlans'
import { around, onCable,  teller, TRUNK, ways, wireLabel, wiring, type Card, type Wire } from './wiring'

const UP = <span className="badge up"><ArrowUp size={12} aria-hidden /> Uplink</span>
const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)
const curve = ({ from, to, level }: Wire) => {
  if (level) { const y = Math.max(from.y, to.y) + 76; return `M${from.x} ${from.y}C${from.x} ${y} ${to.x} ${y} ${to.x} ${to.y}` }
  const m = (from.y + to.y) / 2
  return `M${from.x} ${from.y}C${from.x} ${m} ${to.x} ${m} ${to.x} ${to.y}`
}

/** Which port is connected to which, and what VLANs run there. */
export function PortMap() {
  const { lab, rev, syncs, pairs, lit, toggleLit, setView, find } = useStore()
  const readings = JSON.stringify(Object.entries(syncs).map(([id, s]) => [id, s.up, s.seen, s.traffic]))
  const graph = useMemo(() => buildGraph(lab, syncs), [lab, readings]) // eslint-disable-line react-hooks/exhaustive-deps
  const [picked, setPicked] = useState<string | null>(null)
  // Which VLANs the firewall has, and on which of its ports, is told with the subnets
  const [subnets, setSubnets] = useState<Subnet[]>([])
  useEffect(() => { let gone = false; api.survey().then((s) => { if (!gone) setSubnets(s.subnets) }, () => {}); return () => { gone = true } }, [rev])
  const all = useMemo(() => wiring(lab, graph, subnets), [lab, graph, subnets])
  // Too wide to follow the cables: then only the chosen device with its neighbours
  const large = all.width > 2400
  const { cards, wires, width, height } = useMemo(() => (large && picked && graph.nodes.has(picked) ? wiring(lab, around(graph, picked), subnets) : all), [all, large, picked, lab, graph, subnets])
  const loose = lab.devices.filter((d) => !d.parent && ['router', 'switch', 'ap'].includes(d.kind) && !graph.nodes.has(d.id))
  const [cable, setCable] = useState<string | null>(null)
  const at0 = large ? picked : null
  const frame = useRef<HTMLDivElement>(null)
  useEffect(() => { const f = frame.current; if (f) f.scrollLeft = (f.scrollWidth - f.clientWidth) / 2 }, [width, at0])
  const card = cards.find((c) => c.id === picked)
  const at = card?.id ?? null
  const list = useMemo(() => ways(graph, at).filter((w) => !lit || [w.port, w.far].some((p) => p && (p.untagged === lit || p.tagged.includes(lit)))), [graph, at, lit])
  const idle = waiting(lab, pairs, null)
  const outside = (e: Edge) => [e.a.node, e.b.node].some((n) => graph.nodes.get(n)?.kind === 'internet')
  const unknown = all.wires.filter((w) => (!w.edge.a.port || !w.edge.b.port) && !outside(w.edge)).length
  const net = lab.networks.find((n) => n.id === lit)
  const measured = list.some((w) => w.out !== null || w.in !== null)

  if (!cards.length)
    return (
      <main className="page">
        <h1>Diagram</h1>
        <p className="hint">Nothing is connected yet. Connect your core switch or firewall, and its ports, VLANs and cables show up here.</p>
        <div className="row"><button className="primary" onClick={() => setView('connect')}>Connect a switch or firewall</button><StructureButton>Or draw it by hand</StructureButton></div>
      </main>
    )
  const color = (e: Edge) => {
    if (net) return net.color
    const p = teller(e)
    return p?.mode === 'access' ? lab.networks.find((n) => n.id === p.untagged)?.color ?? TRUNK : TRUNK
  }
  const seen = (e: Edge) => (!net || onCable(e, net.id)) && (cable ? cable === e.id : !at || e.a.node === at || e.b.node === at)
  const pick = (id: string | null) => { setCable(null); setPicked(id === picked ? null : id) }

  return (
    <main className="page port-map">
      <div className="page-head"><div><h1>Diagram</h1><span className="hint">Which port goes to which, and the VLANs on it</span></div>{large && card && <button onClick={() => pick(null)}>Show the whole network</button>}<div className="row"><StructureButton>Change the structure</StructureButton><VlanButton>Edit VLANs</VlanButton></div></div>
      {lab.networks.length > 0 && (
        <div className="vlan-chips" role="group" aria-label="Show one VLAN">
          {[...lab.networks].sort((a, b) => (a.vlan ?? 5000) - (b.vlan ?? 5000)).map((n) => <button key={n.id} aria-pressed={lit === n.id} onClick={() => { setCable(null); toggleLit(n.id) }}><i className="swatch" style={{ background: n.color }} /> {netLabel(n)}</button>)}
        </div>
      )}
      {unknown > 0 && <p className="note">On {unknown} {unknown === 1 ? 'cable' : 'cables'} a port is not known, shown as “?”. LabMap learns it when you connect the switches at both ends under Connect. Or click a device, press Open details, and enter the cable yourself.</p>}
      <section className="map-card">
        <div className="infra" ref={frame}>
          <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="group" aria-label="Diagram. The same cables are listed below.">
            {wires.map((w) => {
              const on = seen(w.edge), path = curve(w), off = idle.has(w.edge.a.node) || idle.has(w.edge.b.node)
              const total = (w.edge.there ?? 0) + (w.edge.back ?? 0)
              return (
                <g key={w.edge.id} opacity={on ? 1 : 0.13} className="pm-wire" onClick={() => setCable(cable === w.edge.id ? null : w.edge.id)}>
                  <path d={path} className="pm-touch" />
                  <path d={path} fill="none" style={{ stroke: color(w.edge) }} strokeWidth={cable === w.edge.id ? 5 : 3} strokeDasharray={w.edge.guess || off ? '3 7' : undefined} strokeLinecap="round" />
                  {total > 0.05 && !off && on && <path d={path} fill="none" className="infra-data" style={{ animationDuration: `${Math.max(0.45, 2 - Math.log10(1 + total) * 0.6)}s` }} />}
                </g>
              )
            })}
            {cards.map((c) => <Box key={c.id} card={c} picked={at === c.id} standby={idle.has(c.id)} seen={seen} color={color} onPick={() => pick(c.id)} />)}
            {wires.map((w) => {
              const text = wireLabel(lab, w.edge)
              if (!text) return null
              const wide = text.length * 6.9 + 20
              const spot = w.level ? { x: (w.from.x + w.to.x) / 2, y: Math.max(w.from.y, w.to.y) + 57 } : { x: w.to.x, y: w.to.y - 40 }
              return (
                <g key={w.edge.id} className="pm-label" transform={`translate(${spot.x}, ${spot.y})`} opacity={seen(w.edge) ? 1 : 0.13} role="button" tabIndex={0} aria-pressed={cable === w.edge.id}
                  aria-label={`Cable, ${text}`} onClick={() => setCable(cable === w.edge.id ? null : w.edge.id)} onKeyDown={(e) => { if (e.key === 'Enter') setCable(cable === w.edge.id ? null : w.edge.id) }}>
                  <rect x={-wide / 2} y={-12} width={wide} height={24} rx={12} style={{ stroke: color(w.edge) }} />
                  <text textAnchor="middle" y={4.5}>{text}</text>
                </g>
              )
            })}
          </svg>
        </div>
        <p className="hint map-hint">↑ is the uplink of a switch. Click a device to see all its ports, a cable to see only that one, or a VLAN above to see where it runs.</p>
      </section>

      <section className="card">
        <div className="card-head">
          <h2>{card ? `Ports of ${card.node.name}` : 'All cables'}{net ? `, VLAN ${netLabel(net)}` : ''}</h2>
          {card && <><button onClick={() => find(card.id)}>Open details</button><button className="icon" aria-label="Close" onClick={() => pick(null)}><X size={16} /></button></>}
        </div>
        {list.length === 0 ? <p className="hint">Nothing to show here.</p> : (
          <div className="table-wrap">
            <table className="pm-table">
              <thead><tr>{!card && <th>From</th>}<th>Port</th><th><span className="sr">goes to</span></th><th>Connected to</th><th>Its port</th><th>Type and VLANs</th>{measured && <th>Traffic</th>}</tr></thead>
              <tbody>
                {list.map((w) => {
                  const tells = w.port && portVlans(lab, w.port) ? w.port : w.far
                  return (
                    <tr key={w.key} className={cable === w.edge?.id ? 'on' : ''}>
                      {!card && <td><b>{w.from}</b></td>}
                      <td><code>{w.port?.name ?? '?'}</code>{w.up && UP}</td>
                      <td>{w.to && <ArrowRight size={15} aria-hidden />}</td>
                      <td>{w.to ? cards.some((c) => c.id === w.other) ? <button className="text" onClick={() => pick(w.other)}><b>{w.to}</b></button> : w.to : <span className="hint">Nothing known</span>}</td>
                      <td>{w.far ? <code>{w.far.name}</code> : w.to && cards.some((c) => c.id === w.other) ? '?' : ''}{w.farUp && UP}</td>
                      <td>{(tells && portVlans(lab, tells)) || <span className="hint">Not known</span>}</td>
                      {measured && <td>{w.out !== null || w.in !== null ? <span title={`Out ${mbit(w.out)}, in ${mbit(w.in)}`}>out {mbit(w.out)}, in {mbit(w.in)}</span> : ''}</td>}
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {loose.length > 0 && (
        <section className="card">
          <h2><Cable size={16} aria-hidden /> No cable known yet</h2>
          <p className="hint">LabMap can’t tell where these are plugged in until these switches are connected under Connect.</p>
          <div className="vlan-chips">{loose.map((d) => <button key={d.id} onClick={() => find(d.id)}><KindIcon kind={d.kind} size={14} /> {d.name}</button>)}</div>
        </section>
      )}
    </main>
  )
}

function Box({ card: c, picked, standby, seen, color, onPick }: { card: Card; picked: boolean; standby: boolean; seen: (e: Edge) => boolean; color: (e: Edge) => string; onPick: () => void }) {
  const d = c.node.device
  const note = [standby && 'Standby', d?.ip !== c.node.name && d?.ip].filter(Boolean).join(', ')
  return (
    <g>
      <g className={`infra-box ${c.node.kind}`} transform={`translate(${c.x}, ${c.y})`} role="button" tabIndex={0} aria-pressed={picked} aria-label={`${c.node.name}, show its ports`} onClick={onPick} onKeyDown={(e) => { if (e.key === 'Enter') onPick() }}>
        <title>{c.node.name}</title>
        <rect width={c.w} height={c.h} rx={10} />
        <g className="infra-icon" transform="translate(14, 17)"><KindIcon kind={c.node.kind} size={20} /></g>
        <text className="infra-name" x={44} y={note ? 26 : 32}>{cut(c.node.name, 28)}</text>
        {note && <text className="infra-note" x={44} y={42}>{note}</text>}
        {c.rows.map((r, i) => (
          <g key={r.label} transform={`translate(14, ${66 + i * 21})`}>
            <title>{`${r.label}: ${r.ports}`}</title>
            <rect className="pm-swatch" y={-10} width={11} height={11} rx={3} style={{ fill: r.color }} />
            <text className="pm-row" x={19}>{cut(r.label, 15)}</text>
            <text className="infra-note" x={132}>{cut(r.ports, 27)}</text>
          </g>
        ))}
        {c.more > 0 && <text className="infra-note" x={33} y={66 + c.rows.length * 21}>and {c.more} more</text>}
      </g>
      {[...c.ups.map((p) => ({ ...p, y: c.y, up: ['switch', 'ap'].includes(c.node.kind) })), ...c.downs.map((p) => ({ ...p, y: c.y + c.h, up: false }))].map((p) => (
        <g key={`${p.edge.id} ${p.y}`} className="pm-plug" transform={`translate(${p.x}, ${p.y})`} opacity={seen(p.edge) ? 1 : 0.3}>
          <title>{`${p.up ? 'Uplink, ' : ''}${p.port ? `port ${p.port.name}` : 'port not known'}`}</title>
          <rect x={-29} y={-11} width={58} height={22} rx={5} style={{ stroke: color(p.edge) }} />
          <text textAnchor="middle" y={4.5}>{p.up && <tspan className="pm-up">↑ </tspan>}{p.port ? cut(p.port.name, p.up ? 6 : 8) : '?'}</text>
        </g>
      ))}
    </g>
  )
}
