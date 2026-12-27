import { Pause, Play, RotateCcw } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { api, type Host, type Survey } from './api'
import { mbit, waiting } from './graph'
import { createHologram, KIND_COLORS, type Hologram, type Under, type View } from './hologram'
import { KindIcon } from './icons'
import { KINDS } from './model'
import { useStore } from './store'
import { buildWorld, wayOut } from './landscape'

/** Everything LabMap knows of, in one landscape, with data on its way between the LANs and the internet. */
export function WorldView({ tabs }: { tabs: React.ReactNode }) {
  const { lab, rev, syncs, pairs, statuses, find, setView } = useStore()
  const [data, setData] = useState<{ survey: Survey; hosts: Host[] } | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    let gone = false
    Promise.all([api.survey(), api.discovered()]).then(([survey, hosts]) => { if (!gone) { setData({ survey, hosts }); setError('') } }, (e) => { if (!gone) setError((e as Error).message) })
    return () => { gone = true }
  }, [rev])
  const readings = JSON.stringify(Object.entries(syncs).map(([id, s]) => [id, s.up, s.traffic]))
  const world = useMemo(() => data && buildWorld(lab, syncs, data.survey.tree.roots, data.survey.subnets, data.hosts), [lab, readings, data]) // eslint-disable-line react-hooks/exhaustive-deps
  const [chosen, setChosen] = useState<string | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
  const [playing, setPlaying] = useState(() => !matchMedia('(prefers-reduced-motion: reduce)').matches)
  const [tip, setTip] = useState<{ on: Under; x: number; y: number } | null>(null)
  const [broken, setBroken] = useState(false)
  const lan = world?.lans.find((l) => `lan ${l.id}` === chosen)
  const node = !lan && chosen ? world?.graph.nodes.get(chosen) : undefined
  const idle = waiting(lab, pairs, failed)

  const host = useRef<HTMLDivElement>(null)
  const hologram = useRef<Hologram | null>(null)
  const seen = useRef<View>(undefined)
  const empty = !world?.graph.nodes.size
  useEffect(() => {
    if (!world || empty) return
    try {
      hologram.current = createHologram(host.current!, world.graph, { pick: (id) => setChosen((c) => (c === id ? null : id)), hover: (on, x, y) => setTip(on && { on, x, y }) }, true, seen.current)
      setBroken(false)
    } catch {
      setBroken(true)
    }
    return () => { seen.current = hologram.current?.view(); hologram.current?.stop(); hologram.current = null; setTip(null) }
  }, [world, empty])
  useEffect(() => hologram.current?.run(playing), [playing, world])
  useEffect(() => {
    if (!world || empty) return
    const down = new Set([...Object.values(pairs).flatMap((p) => p.down), ...Object.entries(statuses).filter(([, s]) => !s.up).map(([id]) => id), ...(failed ? [failed] : [])])
    const blocked = new Set([...idle, ...(failed ? [failed] : [])])
    const runs = world.lans.filter((l) => l.online && (!lan || l === lan)).map((l) => ({ hops: wayOut(world, l.id, blocked), color: l.color, n: lan ? 7 : Math.min(5, 1 + Math.round(Math.log2(1 + l.online) / 2)) })).filter((r) => r.hops.length)
    const colors = new Map(world.lans.map((l) => [`lan ${l.id}`, l.color]))
    const shown = lan ? new Set([chosen!, ...runs.flatMap((r) => r.hops.flatMap((h) => [h.edge.a.node, h.edge.b.node]))]) : null
    if (shown?.has('deck')) for (const n of world.graph.nodes.values()) if (n.quiet) shown.add(n.id)
    hologram.current?.show({
      path: [], pathColor: '', focus: node?.id ?? null, waiting: idle, down, runs, shown,
      only: lan ? new Set(runs.flatMap((r) => r.hops.map((h) => h.edge.id))) : null,
      color: (e) => colors.get(e.b.node) ?? colors.get(e.a.node) ?? '#7fd4ff',
      note: (n) => {
        const l = world.lans.find((x) => `lan ${x.id}` === n.id)
        if (l) return [l.range !== l.title && l.range, `${l.online} online`].filter(Boolean).join(', ')
        if (n.id === 'deck') return 'Cables not known yet'
        return failed === n.id ? 'Off' : idle.has(n.id) ? 'Standby' : lab.pairs.some((p) => [p.primary, p.standby].includes(n.id)) ? 'Active' : n.device && n.device.name !== n.device.ip && !n.device.name.includes(n.device.ip) ? n.device.ip : ''
      },
    })
  }, [world, empty, chosen, failed, JSON.stringify([pairs, Object.entries(statuses).map(([id, s]) => [id, s.up])])]) // eslint-disable-line react-hooks/exhaustive-deps

  if (error || !data) return <main className="page"><h1>3D view</h1>{error ? <p className="error" role="alert">{error}</p> : <p className="hint">Loading…</p>}</main>
  if (!world || empty)
    return (
      <main className="page">
        <h1>3D view</h1>
        <p className="hint">LabMap doesn’t know your network yet.</p>
        <p><button className="primary" onClick={() => setView('overview')}>Map my network</button></p>
      </main>
    )
  const nameOf = (id: string) => world.graph.nodes.get(id)?.name ?? ''
  const kinds = [...new Set(world.lans.flatMap((l) => l.hosts.map((h) => h.kind)))]
  return (
    <div className="flow">
      <main className="holo world" aria-label="The whole network in 3D. The LANs are also listed beside it.">
        <div ref={host} className="holo-stage" />
        {tabs}
        {broken && <p className="holo-broken">This browser can't show 3D graphics. The LANs are still listed here.</p>}
        {tip && (
          <div className="holo-tip" style={{ transform: `translate(${tip.x}px, ${tip.y}px)` }}>
            {tip.on.host ? <><b>{tip.on.host.name}</b><span>{tip.on.host.ip}</span><span>{KINDS[tip.on.host.kind].label}</span></>
              : tip.on.edge ? <><b>{nameOf(tip.on.edge.a.node)} – {nameOf(tip.on.edge.b.node)}</b>
                {tip.on.edge.there !== null ? <span>Down {mbit(tip.on.edge.there)}, up {mbit(tip.on.edge.back)}</span> : <span>{tip.on.edge.guess ? 'Connected, but the cables are not known' : 'Not measured'}</span>}</>
                : tip.on.node && <><b>{nameOf(tip.on.node)}</b><span>{world.graph.nodes.get(tip.on.node)?.device?.ip}</span></>}
          </div>
        )}
        <p className="holo-hint">Drag to turn, scroll to zoom, click a LAN to follow its data</p>
        <div className="holo-tools">
          <button onClick={() => setPlaying(!playing)}>{playing ? <Pause size={14} aria-hidden /> : <Play size={14} aria-hidden />} {playing ? 'Pause' : 'Play'}</button>
          <button onClick={() => hologram.current?.reset()}><RotateCcw size={14} aria-hidden /> Reset view</button>
        </div>
      </main>
      <aside className="panel" aria-label="The whole network">
        <h2>Whole network</h2>
        <p className="hint">The lights are a simulation: they show the way data takes between each LAN and the internet, not how much. {world.graph.edges.some((e) => e.there !== null) ? 'Point at a cable for the speed at the last check.' : 'Speeds are known once the switches are read over SNMP.'}</p>
        {world.loose > 0 && <p className="note">The cables of {world.loose} {world.loose === 1 ? 'switch are' : 'switches are'} not known yet, so {world.loose === 1 ? 'it stands' : 'they stand'} together. <button className="text" onClick={() => setView('overview')}>Enter the SNMP community</button> to see how they are connected.</p>}

        {node && node.device && (
          <section>
            <h3>{node.name}</h3>
            <p className="hint">{[KINDS[node.kind].label, node.device.ip, node.device.addresses.length > 0 && `${node.device.addresses.length + 1} addresses`].filter(Boolean).join(', ')}</p>
            <button onClick={() => find(node.id)}>Show in the diagram</button>
          </section>
        )}

        {lab.pairs.filter((p) => world.graph.nodes.has(p.primary) && world.graph.nodes.has(p.standby)).map((p) => {
          const active = pairs[p.id]?.active ?? p.primary
          const off = failed === p.primary || failed === p.standby
          const other = active === p.primary ? p.standby : p.primary
          return (
            <section key={p.id}>
              <h3>Firewalls</h3>
              <p><b>{nameOf(off ? other : active)}</b> {off ? 'would do the work' : 'is working'}.</p>
              <button onClick={() => setFailed(off ? null : active)}>{off ? 'Back to how it is now' : `What if ${nameOf(active)} fails?`}</button>
            </section>
          )
        })}

        <section>
          <h3>LANs</h3>
          <ul className="lan-list">
            {world.lans.map((l) => (
              <li key={l.id}>
                <button aria-pressed={l === lan} onClick={() => setChosen(l === lan ? null : `lan ${l.id}`)}>
                  <i className="swatch" style={{ background: l.color }} /><span>{l.title}{l.range && l.range !== l.title && <small>{l.range}</small>}</span><em>{l.online}</em>
                </button>
                {l === lan && (
                  <ul className="lan-hosts">
                    {l.gateway && <li><span>Gateway</span><code>{l.gateway}</code></li>}
                    {l.hosts.map((h) => <li key={h.id}><KindIcon kind={h.kind} size={14} /><span>{h.name}</span><code>{h.ip}</code></li>)}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        </section>

        <section>
          <h3>What you see</h3>
          <ul className="world-key">
            {(['internet', 'router', 'switch'] as const).map((k) => <li key={k}><i className="swatch" style={{ background: KIND_COLORS[k] }} /> {KINDS[k].label}</li>)}
            {kinds.length > 0 && <li className="hint">Each LAN has its own colour. The small blocks on it are its devices: point at one to see what it is.</li>}
          </ul>
        </section>
      </aside>
    </div>
  )
}
