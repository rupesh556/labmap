import { ArrowDown, ArrowUp, Pause, Play, RotateCcw } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { buildGraph, mbit, route, waiting, type Edge } from './graph'
import { createHologram, type Hologram } from './hologram'
import { WorldView } from './World'
import { BuildingView } from './Building'
import { netLabel, portVlans, type Lab, type Port } from './model'
import { useStore } from './store'

const HOLO = '#74f1ff'

export default function Flow() {
  const [show, setShow] = useState<'whole' | 'building' | 'cables'>('whole')
  const tabs = (
    <div className="holo-tabs" role="group" aria-label="What to show">
      <button aria-pressed={show === 'whole'} onClick={() => setShow('whole')}>Whole network</button>
      <button aria-pressed={show === 'building'} onClick={() => setShow('building')}>Building</button>
      <button aria-pressed={show === 'cables'} onClick={() => setShow('cables')}>Cables and path</button>
    </div>
  )
  return show === 'whole' ? <WorldView tabs={tabs} /> : show === 'building' ? <BuildingView tabs={tabs} /> : <Cables tabs={tabs} />
}

/** The network as a hologram: which way data goes, and what is plugged into what. */
function Cables({ tabs }: { tabs: React.ReactNode }) {
  const { lab, syncs, pairs, lit, toggleLit, check } = useStore()
  // The poll brings the same readings again and again: only new ones may rebuild the scene
  const readings = JSON.stringify(Object.entries(syncs).map(([id, s]) => [id, s.up, s.seen, s.traffic]))
  const graph = useMemo(() => buildGraph(lab, syncs), [lab, readings]) // eslint-disable-line react-hooks/exhaustive-deps
  const names = useMemo(() => [...graph.nodes.values()], [graph])
  const working = lab.pairs.map((p) => pairs[p.id]?.active ?? p.primary)
  const pick = useMemo(() => {
    const goal = names.find((n) => n.kind === 'internet') ?? names.find((n) => working.includes(n.id)) ?? names.find((n) => n.kind === 'router') ?? names.find((n) => n.kind === 'switch')
    const start = names.find((n) => !['internet', 'router', 'switch', 'ap'].includes(n.kind) && !n.seen) ?? names.find((n) => n.kind === 'switch' && n !== goal) ?? names.find((n) => n !== goal)
    const core = [...names].filter((n) => n.kind === 'switch').sort((a, b) => count(graph.edges, b.id) - count(graph.edges, a.id))[0]
    return { from: start?.id ?? '', to: goal?.id ?? '', focus: core?.id ?? names[0]?.id ?? '' }
  }, [names]) // eslint-disable-line react-hooks/exhaustive-deps
  const [chosen, setChosen] = useState<{ from?: string; to?: string; focus?: string }>({})
  const has = (id?: string) => (id && graph.nodes.has(id) ? id : undefined)
  const from = has(chosen.from) ?? pick.from, to = has(chosen.to) ?? pick.to, focus = has(chosen.focus) ?? pick.focus
  const [failed, setFailed] = useState<string | null>(null)
  const [playing, setPlaying] = useState(() => !matchMedia('(prefers-reduced-motion: reduce)').matches)
  const [tip, setTip] = useState<{ edge: Edge; x: number; y: number } | null>(null)
  const [broken, setBroken] = useState(false)

  const idle = waiting(lab, pairs, failed)
  const path = route(lab, graph, from, to, idle)
  const name = (id: string) => graph.nodes.get(id)?.name ?? ''
  const color = (e: Edge) => {
    const p = [e.a, e.b].map((x) => x.port).find((x) => x?.untagged && x.mode === 'access')
    return lab.networks.find((n) => n.id === (lit ?? p?.untagged))?.color ?? HOLO
  }

  const host = useRef<HTMLDivElement>(null)
  const hologram = useRef<Hologram | null>(null)
  useEffect(() => {
    if (!graph.nodes.size) return
    try {
      hologram.current = createHologram(host.current!, graph, {
        pick: (id) => setChosen((c) => ({ ...c, focus: id })),
        hover: (on, x, y) => setTip(on?.edge ? { edge: on.edge, x, y } : null),
      })
      setBroken(false)
    } catch {
      setBroken(true)
    }
    return () => { hologram.current?.stop(); hologram.current = null; setTip(null) }
  }, [graph])
  useEffect(() => hologram.current?.run(playing), [playing, graph])
  useEffect(() => {
    const down = new Set([...Object.values(pairs).flatMap((p) => p.down), ...(failed ? [failed] : [])])
    const first = path?.[0]
    hologram.current?.show({
      path: path ?? [], pathColor: first ? color(first.edge) : HOLO, focus, waiting: idle, down, color,
      only: lit ? new Set(graph.edges.filter((e) => [e.a, e.b].some(({ port }) => port?.untagged === lit || port?.tagged.includes(lit))).map((e) => e.id)) : null,
      note: (n) => (down.has(n.id) ? 'Off' : idle.has(n.id) ? 'Standby' : working.includes(n.id) || (failed && lab.pairs.some((p) => [p.primary, p.standby].includes(n.id))) ? 'Active' : n.device?.model ?? ''),
    })
  }, [graph, from, to, focus, failed, lit, JSON.stringify(pairs)]) // eslint-disable-line react-hooks/exhaustive-deps

  if (!graph.nodes.size)
    return (
      <main className="page">
        <h1>3D view</h1>
        {tabs}
        <p className="hint">Nothing is connected yet. Connect a port under Inventory, or let LabMap follow a real switch under Ports.</p>
      </main>
    )

  const options = names.map((n) => <option key={n.id} value={n.id}>{n.name}{n.seen ? ` (${where(graph.edges, n.id, name)})` : ''}</option>)
  const plugged = graph.edges.flatMap((e) => (e.a.node === focus ? [{ e, port: e.a.port, far: e.b, down: e.there, up: e.back }] : e.b.node === focus ? [{ e, port: e.b.port, far: e.a, down: e.back, up: e.there }] : []))
    .sort((a, b) => (a.port?.name ?? '').localeCompare(b.port?.name ?? '', undefined, { numeric: true }))
  const measured = graph.edges.some((e) => e.there !== null)
  const stops = path && [from, ...path.map((h) => (h.reverse ? h.edge.a.node : h.edge.b.node))]
  return (
    <div className="flow">
      <main className="holo" aria-label="The network in 3D. The path and the connections are also listed beside it.">
        <div ref={host} className="holo-stage" />
        {tabs}
        {broken && <p className="holo-broken">This browser can't show 3D graphics. The path and the connections are still listed here.</p>}
        {tip && (
          <div className="holo-tip" style={{ transform: `translate(${tip.x}px, ${tip.y}px)` }}>
            <b>{name(tip.edge.a.node)} {tip.edge.a.port?.name} – {name(tip.edge.b.node)} {tip.edge.b.port?.name}</b>
            {tip.edge.a.port && <span>{portVlans(lab, tip.edge.a.port)}</span>}
            <span>To {name(tip.edge.b.node)}: {mbit(tip.edge.there)}</span>
            <span>To {name(tip.edge.a.node)}: {mbit(tip.edge.back)}</span>
          </div>
        )}
        <p className="holo-hint">Drag to turn, scroll to zoom, click a device to see what is connected to it</p>
        <div className="holo-tools">
          <button onClick={() => setPlaying(!playing)}>{playing ? <Pause size={14} aria-hidden /> : <Play size={14} aria-hidden />} {playing ? 'Pause' : 'Play'}</button>
          <button onClick={() => hologram.current?.reset()}><RotateCcw size={14} aria-hidden /> Reset view</button>
        </div>
      </main>
      <aside className="panel" aria-label="Data flow">
        <h2>Which way data goes</h2>
        <div className="row">
          <label className="field"><span>From</span><select value={from} onChange={(e) => setChosen({ ...chosen, from: e.target.value })}>{options}</select></label>
          <label className="field"><span>To</span><select value={to} onChange={(e) => setChosen({ ...chosen, to: e.target.value })}>{options}</select></label>
        </div>
        {stops ? (
          <ol className="stops">
            {stops.map((id, i) => {
              const into = path![i - 1], out = path![i]
              const a = into && (into.reverse ? into.edge.a : into.edge.b).port
              const b = out && (out.reverse ? out.edge.b : out.edge.a).port
              return <li key={i}><b>{name(id)}</b>{a && <PathPort way="in" port={a} lab={lab} />}{b && <PathPort way="out" port={b} lab={lab} />}</li>
            })}
          </ol>
        ) : <p className="hint">{from === to ? 'Choose two different devices.' : 'No way found: a cable is missing, or a port on the way doesn’t carry this VLAN.'}</p>}
        <p className="hint">Answers come back the same way. {measured ? `Small lights are data measured at the last check${check?.at && !check.auto ? `, ${new Date(check.at * 1000).toLocaleString()}` : ''}.` : 'To see how much data each cable carries, follow the switches under Ports and check the network.'}</p>

        {lab.pairs.map((p) => {
          const active = failed === p.primary ? p.standby : failed === p.standby ? p.primary : pairs[p.id]?.active ?? null
          const shown = active ?? p.primary
          const both = failed === p.primary || failed === p.standby
          return (
            <section key={p.id}>
              <h3>Firewalls</h3>
              <p>{active ? <><b>{name(active) || deviceName(lab, active)}</b> {both ? 'would do the work' : 'is working'}{plug(graph.edges, active, name)}.</> : <>Not known yet which one is working. Shown as if it is {deviceName(lab, p.primary)}.</>}</p>
              <button onClick={() => setFailed(both ? null : shown)}>{both ? 'Back to how it is now' : `What if ${deviceName(lab, shown)} fails?`}</button>
            </section>
          )
        })}

        <section>
          <h3>What is connected to</h3>
          <select aria-label="Device" value={focus} onChange={(e) => setChosen({ ...chosen, focus: e.target.value })}>{options}</select>
          <ul className="plugged">
            {plugged.map(({ e, port, far, down, up }) => (
              <li key={e.id}>
                <code>{port?.name ?? '–'}</code>
                <button className="text" onClick={() => setChosen({ ...chosen, focus: far.node })}>{name(far.node)}{far.port && <small> port {far.port.name}</small>}</button>
                {port && portVlans(lab, port) && <span className="vlans">{port.uplink ? 'Uplink, ' : ''}{portVlans(lab, port)}</span>}
                {down !== null && <span title={`To ${name(far.node)}: ${mbit(down)}. From it: ${mbit(up)}.`}><ArrowUp size={12} aria-label="out" />{mbit(down)} <ArrowDown size={12} aria-label="in" />{mbit(up)}</span>}
              </li>
            ))}
          </ul>
          <div className="row">
            <button onClick={() => setChosen({ ...chosen, from: focus })}>Path from here</button>
            <button onClick={() => setChosen({ ...chosen, to: focus })}>Path to here</button>
          </div>
        </section>

        {lab.networks.length > 0 && (
          <section>
            <h3>Show one VLAN</h3>
            <div className="vlan-chips">
              {lab.networks.map((n) => <button key={n.id} aria-pressed={lit === n.id} onClick={() => toggleLit(n.id)}><i className="swatch" style={{ background: n.color }} /> {netLabel(n)}</button>)}
            </div>
          </section>
        )}
        {graph.loose > 0 && <p className="hint">{graph.loose === 1 ? '1 device has' : `${graph.loose} devices have`} no cable and {graph.loose === 1 ? 'is' : 'are'} not shown here.</p>}
      </aside>
    </div>
  )
}

function PathPort({ way, port, lab }: { way: string; port: Port; lab: Lab }) {
  const vlans = portVlans(lab, port)
  return <span>{way} <code>{port.name}</code>{vlans && ` ${vlans}`}</span>
}

const count = (edges: Edge[], id: string) => edges.filter((e) => e.a.node === id || e.b.node === id).length
const deviceName = (lab: Lab, id: string) => lab.devices.find((d) => d.id === id)?.name ?? 'the other one'

/** "Core port g5", for something a switch sees. */
function where(edges: Edge[], id: string, name: (id: string) => string): string {
  const e = edges.find((x) => x.b.node === id)
  return e ? `${name(e.a.node)} port ${e.a.port?.name}` : ''
}
/** ", on Core port g1": where a firewall is plugged into the network. */
function plug(edges: Edge[], id: string, name: (id: string) => string): string {
  const found = edges.flatMap((e) => (e.a.node === id ? [e.b] : e.b.node === id ? [e.a] : [])).filter((x) => x.port && x.port.ifindex !== null)
  return found.length ? `, on ${found.map((x) => `${name(x.node)} port ${x.port!.name}`).join(' and ')}` : ''
}
