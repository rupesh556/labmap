import { Pause, Play, RotateCcw, Tags } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { api, type Survey } from './api'
import { mbit, waiting } from './graph'
import { createHologram, KIND_COLORS, type Hologram, type Under, type View } from './hologram'
import { KINDS } from './model'
import { useStore } from './store'
import { StructureButton } from './Structure'
import { buildWorld, wayOut } from './landscape'
import { VlanButton, VlanList } from './Vlans'
import { lanesOn } from './lanes'

/** The infrastructure in one landscape, with data on its way to the internet. The VLANs show when asked for. */
export function WorldView({ tabs }: { tabs: React.ReactNode }) {
  const { lab, rev, syncs, pairs, find, setView } = useStore()
  const [data, setData] = useState<Survey | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    let gone = false
    api.survey().then((survey) => { if (!gone) { setData(survey); setError('') } }, (e) => { if (!gone) setError((e as Error).message) })
    return () => { gone = true }
  }, [rev])
  const readings = JSON.stringify(Object.entries(syncs).map(([id, s]) => [id, s.up, s.traffic]))
  const [vlans, setVlans] = useState(false)
  const world = useMemo(() => data && buildWorld(lab, syncs, data.tree.roots, data.subnets, vlans), [lab, readings, data, vlans]) // eslint-disable-line react-hooks/exhaustive-deps
  const [chosen, setChosen] = useState<string | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
  const [playing, setPlaying] = useState(() => !matchMedia('(prefers-reduced-motion: reduce)').matches)
  const [tip, setTip] = useState<{ on: Under; x: number; y: number } | null>(null)
  const [broken, setBroken] = useState(false)
  const lan = vlans ? world?.lans.find((l) => `lan ${l.id}` === chosen) : undefined
  const node = !lan && chosen ? world?.graph.nodes.get(chosen) : undefined
  const idle = waiting(lab, pairs, failed)

  const host = useRef<HTMLDivElement>(null)
  const hologram = useRef<Hologram | null>(null)
  const seen = useRef<View>(undefined)
  const fresh = useRef(false) // begin where everything fits
  const show = (on: boolean) => { fresh.current = true; setVlans(on); setChosen(null) }
  const empty = !world?.graph.nodes.size
  useEffect(() => {
    if (!world || empty) return
    try {
      hologram.current = createHologram(host.current!, world.graph, { pick: (id) => setChosen((c) => (c === id ? null : id)), hover: (on, x, y) => setTip(on && { on, x, y }) }, true, fresh.current ? undefined : seen.current)
      fresh.current = false
      setBroken(false)
    } catch {
      setBroken(true)
    }
    return () => { seen.current = hologram.current?.view(); hologram.current?.stop(); hologram.current = null; setTip(null) }
  }, [world, empty])
  useEffect(() => hologram.current?.run(playing), [playing, world])
  useEffect(() => {
    if (!world || empty) return
    const down = new Set(failed ? [failed] : [])
    const blocked = new Set([...idle, ...(failed ? [failed] : [])])
    const runs = world.starts.filter((s) => !lan || s.id === chosen).map((s) => ({ hops: wayOut(world, s.id, blocked), color: s.color, n: lan ? 7 : world.starts.length > 8 ? 1 : 3 })).filter((r) => r.hops.length)
    const colors = new Map(world.lans.map((l) => [`lan ${l.id}`, l.color]))
    const shown = lan ? new Set([chosen!, ...runs.flatMap((r) => r.hops.flatMap((h) => [h.edge.a.node, h.edge.b.node]))]) : null
    if (shown?.has('deck')) for (const n of world.graph.nodes.values()) if (n.quiet) shown.add(n.id)
    hologram.current?.show({
      path: [], pathColor: '', focus: node?.id ?? null, waiting: idle, down, runs, shown,
      only: lan ? new Set(runs.flatMap((r) => r.hops.map((h) => h.edge.id))) : null,
      color: (e) => colors.get(e.b.node) ?? colors.get(e.a.node) ?? '#7fd4ff',
      note: (n) => {
        const l = world.lans.find((x) => `lan ${x.id}` === n.id)
        if (l) return [l.cidr !== l.title && l.cidr, l === lan && l.from && `from ${l.from.name}${l.port ? `, port ${l.port}` : ''}`].filter(Boolean).join(', ')
        if (n.id === 'deck') return 'Cables not known yet'
        return failed === n.id ? 'Off' : idle.has(n.id) ? 'Standby' : lab.pairs.some((p) => [p.primary, p.standby].includes(n.id)) ? 'Active' : n.device && n.device.name !== n.device.ip && !n.device.name.includes(n.device.ip) ? n.device.ip : ''
      },
    })
  }, [world, empty, chosen, failed, JSON.stringify(pairs)]) // eslint-disable-line react-hooks/exhaustive-deps

  if (error || !data) return <main className="page"><h1>3D view</h1>{error ? <p className="error" role="alert">{error}</p> : <p className="hint">Loading…</p>}</main>
  if (!world || empty)
    return (
      <main className="page">
        <h1>3D view</h1>
        <p className="hint">LabMap doesn’t know your network yet.</p>
        <p><button className="primary" onClick={() => setView('connect')}>Connect a switch or firewall</button></p>
      </main>
    )
  const nameOf = (id: string) => world.graph.nodes.get(id)?.name ?? ''
  const count = (n: number) => `${n} ${n === 1 ? 'VLAN' : 'VLANs'}`
  const tint = (l: { id: string }) => world.lans.find((x) => x.id === l.id)?.color
  return (
    <div className="flow">
      <main className="holo world" aria-label="The infrastructure in 3D">
        <div ref={host} className="holo-stage" />
        {tabs}
        {broken && <p className="holo-broken">This browser can't show 3D graphics. The VLANs are still listed here.</p>}
        {tip && (
          <div className="holo-tip" style={{ transform: `translate(${tip.x}px, ${tip.y}px)` }}>
            {tip.on.edge ? <><b>{nameOf(tip.on.edge.a.node)} – {nameOf(tip.on.edge.b.node)}</b>
                {tip.on.edge.there !== null ? <span>Down {mbit(tip.on.edge.there)}, up {mbit(tip.on.edge.back)}</span> : <span>{tip.on.edge.guess ? 'Connected, but the cables are not known' : 'Not measured'}</span>}</>
                : tip.on.node && <><b>{nameOf(tip.on.node)}</b><span>{world.graph.nodes.get(tip.on.node)?.device?.ip}</span></>}
          </div>
        )}
        <p className="holo-hint">Drag to turn, scroll to zoom, click the firewall or a switch to see its VLANs</p>
        <div className="holo-tools">
          <button aria-pressed={vlans} onClick={() => show(!vlans)}><Tags size={14} aria-hidden /> {vlans ? 'Hide VLANs' : 'Show VLANs'}</button>
          <button onClick={() => setPlaying(!playing)}>{playing ? <Pause size={14} aria-hidden /> : <Play size={14} aria-hidden />} {playing ? 'Pause' : 'Play'}</button>
          <button onClick={() => hologram.current?.reset()}><RotateCcw size={14} aria-hidden /> Reset view</button>
        </div>
      </main>
      <aside className="panel" aria-label="The whole network">
        <h2>Whole network</h2>
        <p className="hint">The lights are a simulation: they show the way data takes to the internet, not how much.</p>
        <div className="row"><StructureButton>Change the structure</StructureButton><VlanButton>Edit VLANs</VlanButton></div>
        {world.loose > 0 && <p className="note">The cables of {world.loose} {world.loose === 1 ? 'switch are' : 'switches are'} not known yet, so {world.loose === 1 ? 'it stands' : 'they stand'} together. <StructureButton className="text">Tell how they are connected</StructureButton>, or connect them under Connect.</p>}

        {node && node.device && (
          <section>
            <h3>{node.name}</h3>
            <p className="hint">{[KINDS[node.kind].label, node.device.ip].filter(Boolean).join(', ')}</p>
            {(node.kind === 'router' || node.kind === 'switch') && <><h4>{count(lanesOn(lab, world.lans, node.id).length)}</h4><VlanList all={world.lans} on={node.id} color={tint} /></>}
            <button onClick={() => find(node.id)}>Open details</button>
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

        {vlans && (
          <section>
            <h3>{count(world.lans.length)}</h3>
            <VlanList all={world.lans} color={tint} picked={lan?.id} onPick={(id) => setChosen(chosen === `lan ${id}` ? null : `lan ${id}`)} />
          </section>
        )}

        <section>
          <h3>What you see</h3>
          <ul className="world-key">
            {(['internet', 'router', 'switch'] as const).map((k) => <li key={k}><i className="swatch" style={{ background: KIND_COLORS[k] }} /> {KINDS[k].label}</li>)}
            {vlans && <li className="hint">Each VLAN has its own colour. Click one to follow its way.</li>}
          </ul>
        </section>
      </aside>
    </div>
  )
}
