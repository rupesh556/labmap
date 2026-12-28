import { Check, Info, Network, Play, Radar, RefreshCw, Square, Tags, TriangleAlert, X } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react'
import { api, type Change, type MapChanges, type Survey, type TreeNode, type VlanCheck } from './api'
import { KindIcon } from './icons'
import { Infra } from './Infra'
import { useStore } from './store'
import { StructureButton } from './Structure'
import { VlanButton, VlanList } from './Vlans'
import { foldGateways, lanes, lanesOn, mainWall, strayGateways } from './lanes'

const STEPS = { scan: 'Looking for subnets and devices', ask: 'Asking the devices which of them are switches and firewalls', read: 'Reading ports, VLANs and cables from the switches' }

/** The infrastructure on one page: firewalls, switches and what they are plugged into. The VLANs show when asked for. */
export function Overview() {
  const { lab, rev, save, syncs, setView, find, change, notify } = useStore()
  const [survey, setSurvey] = useState<Survey | null>(null)
  const [community, setCommunity] = useState('')
  const [error, setError] = useState('')
  const [open, setOpen] = useState(false)
  const [picked, setPicked] = useState<string | null>(null)
  const [vlans, setVlans] = useState(false)

  const refresh = useCallback(async () => {
    try {
      const [s, sync] = await Promise.all([api.survey(), api.sync()])
      setSurvey(s)
      setError('')
      await useStore.getState().applySync(sync)
    } catch (e) {
      setError((e as Error).message)
    }
  }, [])
  // A new revision is a change in the lab, or something read from a switch
  useEffect(() => { void refresh() }, [refresh, rev])
  const running = !!survey?.running
  useEffect(() => {
    if (!running) return
    const t = setInterval(() => void refresh(), 1500)
    return () => clearInterval(t)
  }, [running, refresh])

  async function act(call: () => Promise<Survey>) {
    try { setSurvey(await call()); setError('') } catch (e) { setError((e as Error).message) }
  }
  const start = (e: FormEvent) => { e.preventDefault(); void act(() => api.startSurvey(community)); setCommunity(''); setOpen(false) }

  const all = useMemo(() => lanes(lab, survey?.subnets ?? []), [lab, survey])

  if (!survey) return <main className="page"><h1>Overview</h1>{error ? <p className="error" role="alert">{error}</p> : <p className="hint">Loading…</p>}</main>
  const { subnets, scan, tree } = survey
  const switches = lab.devices.filter((d) => d.kind === 'switch' && !d.parent)
  const read = switches.filter((d) => syncs[d.id]?.read).length
  const lone = tree.roots.filter((n) => !n.children.length && n.kind !== 'internet')
  const mapped = survey.at !== null || subnets.length > 0 || lab.devices.length > 0
  const wall = mainWall(lab)
  // Only the firewall itself knows all its VLANs
  const told = lab.devices.some((d) => d.kind === 'router' && syncs[d.id]?.following && !survey.vlans.silent.includes(d.name))
  const stray = strayGateways(lab, wall)
  const at = lab.devices.find((d) => d.id === picked)
  const mismatches = survey.vlans.found.filter((f) => f.bad).length
  const count = (n: number, one: string, more: string) => `${n} ${n === 1 ? one : more}`

  return (
    <main className="page overview">
      <div className="page-head">
        <div><h1>Overview</h1>{survey.at !== null && <span className="hint">Mapped {new Date(survey.at * 1000).toLocaleString()}</span>}</div>
        {mapped && !running && <button className={open ? '' : 'primary'} aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Close' : <><RefreshCw size={15} aria-hidden /> Map again</>}</button>}
      </div>

      {running ? (
        <section className="survey" role="status">
          <Radar size={22} className="turning" aria-hidden />
          <div>
            <b>{STEPS[survey.step as keyof typeof STEPS] ?? 'Starting'}</b>
            <p className="hint">
              {survey.step !== 'scan' ? 'This takes up to a minute.' : scan.searching ? 'Finding out which subnets there are…'
                : `${scan.done} of ${scan.total} addresses checked, ${scan.found} devices found`}
            </p>
          </div>
          {survey.step === 'scan' && !scan.searching && <progress value={scan.done} max={scan.total || 1} aria-label="Addresses checked" />}
          <button onClick={() => void act(api.stopSurvey)}><Square size={14} aria-hidden /> Stop</button>
        </section>
      ) : (!mapped || open) && (
        <form className="survey" onSubmit={start}>
          <label className="field"><span>SNMP community of your switches and firewalls</span>
            <input type="password" autoComplete="off" value={community} placeholder={survey.known ? 'Saved. Enter one to add another' : 'For example public'} onChange={(e) => setCommunity(e.target.value)} />
          </label>
          <button className="primary" disabled={save !== 'saved'}><Play size={15} aria-hidden /> Map my network</button>
          <p className="hint">Finds the subnets, devices, switches, VLANs and cables by itself. It only reads. {survey.known ? '' : 'Without a community it finds the subnets and devices, but not the VLANs and ports. '}
            Several communities: put a space between them. It is sent to the devices found that could be a switch or firewall.</p>
        </form>
      )}
      {error && <p className="error" role="alert">{error}</p>}
      {survey.error && !running && <p className="error" role="alert">{survey.error}</p>}
      {survey.at !== null && !running && survey.gear === 0 && (
        <p className="note">{survey.asked ? 'No switch or firewall answered over SNMP. Check that SNMP v2c is on there, that the community is right, and that this server’s IP address is allowed to ask.'
          : 'No SNMP community was given, so the VLANs, switch ports and cables are not known yet.'}</p>
      )}
      {!running && survey.reading.length > 0 && <Reading rows={survey.reading} />}

      {mapped && (
        <>
          {wall && stray.length > 0 && (
            <div className="todo"><div>
              <span>{stray.length === 1 ? `${stray[0].name} looks like` : `${stray.length} routers look like`} the VLAN gateways of {wall.name}, not {stray.length === 1 ? 'a firewall' : 'firewalls'} of their own.</span>
              <button onClick={() => { change((l) => foldGateways(l, wall, stray)); notify('Now shown as one firewall. Undo brings the boxes back.') }}>Show as one firewall</button>
            </div></div>
          )}
          <section className="map-card">
            <div className="map-head">
              <h2>Your infrastructure</h2>
              <button aria-pressed={vlans} onClick={() => setVlans(!vlans)}><Tags size={15} aria-hidden /> {vlans ? 'Hide VLANs' : 'Show VLANs'}</button>
              <StructureButton><Network size={15} aria-hidden /> Change the structure</StructureButton>
            </div>
            <Infra roots={tree.roots} subnets={subnets} vlans={vlans} picked={picked} onPick={(id) => setPicked(id === picked ? null : id)} />
            {!at && <p className="hint map-hint">Click the firewall or a switch to see its VLANs.</p>}
          </section>

          {(at || vlans) && (
            <section className="card vlans-card">
              <div className="card-head">
                <h2>{at ? `${at.name}: ${count(lanesOn(lab, all, at.id).length, 'VLAN', 'VLANs')}` : count(all.length, 'VLAN', 'VLANs')}</h2>
                <VlanButton>Edit VLANs</VlanButton>
                {at && <button onClick={() => find(at.id)}>Open details</button>}
                {at && <button className="icon" aria-label="Close" onClick={() => setPicked(null)}><X size={16} /></button>}
              </div>
              <VlanList all={all} on={at?.id} />
              {!told && <p className="hint">Is one missing? LabMap found these by trying addresses, so a VLAN where nothing answers this server stays hidden. For the full list, let LabMap read the firewall over SNMP with <b>Map again</b>, or add it under <b>Edit VLANs</b>.</p>}
            </section>
          )}

          <details className="more-info" open={mismatches > 0 || undefined}>
            <summary>More details{mismatches > 0 && <span className="badge bad">{count(mismatches, 'VLAN mismatch', 'VLAN mismatches')}</span>}</summary>
            {switches.length > read && <p className="hint">{switches.length - read} of {switches.length} switches are not read over SNMP, so LabMap can’t tell their ports and cables by itself. <button className="text" onClick={() => { setOpen(true); window.scrollTo({ top: 0 }) }}>Enter community</button></p>}
            <div className="cards two">
              <VlanCard check={survey.vlans} enter={() => { setOpen(true); window.scrollTo({ top: 0 }) }} />
              <Changes history={survey.history} />
            </div>
            <section className="card">
              <h2>From start to end</h2>
              {tree.roots.length === 0 ? <p className="hint">Nothing is mapped yet.</p> : <>
                <p className="hint">Where data comes in is at the top. Every step to the right is one cable further, with the port it goes through.</p>
                <ul className="way">{tree.roots.filter((n) => n.children.length || n.kind === 'internet').map((n) => <Step key={n.id} n={n} />)}</ul>
                {lone.length > 0 && (
                  <details className="lone">
                    <summary>{lone.length} {lone.length === 1 ? 'device' : 'devices'} whose cables are not known yet</summary>
                    <ul className="way">{lone.map((n) => <Step key={n.id} n={n} />)}</ul>
                  </details>
                )}
                {tree.unplaced > 0 && <p className="hint">Other devices are under <button className="text" onClick={() => setView('discover')}>Discover</button>.</p>}
              </>}
            </section>
          </details>
        </>
      )}
    </main>
  )
}

/** Is the data coming in? One line for every switch and firewall. */
function Reading({ rows }: { rows: Survey['reading'] }) {
  const good = rows.filter((r) => r.ok).length, bad = rows.length - good
  return (
    <details className="card reading" open={good === 0 || rows.some((r) => r.id && !r.ok) || undefined}>
      <summary><b>Data from your switches and firewalls</b> <span className={`badge ${good ? 'good' : 'bad'}`}>{good} read</span>{bad > 0 && <span className="badge">{bad} not read</span>}</summary>
      <ul>
        {rows.map((r) => (
          <li key={r.id || r.ip}>
            <i className={`dot ${r.ok ? 'up' : 'down'}`} />
            <span><b>{r.name || r.ip}</b>{r.name && r.name !== r.ip && <> <code>{r.ip}</code></>}</span>
            <span className={r.ok ? '' : 'error'}>{r.text}{r.read !== null && <small> Last read {new Date(r.read * 1000).toLocaleString()}</small>}</span>
          </li>
        ))}
      </ul>
      {rows.some((r) => r.text.startsWith('No answer')) && <p className="hint">No answer means one of three things: SNMP v2c is off there, the community is a different one, or it doesn’t allow this server’s IP address.</p>}
    </details>
  )
}

function VlanCard({ check: v, enter }: { check: VlanCheck; enter: () => void }) {
  const { lab, find } = useStore()
  const bad = v.found.filter((f) => f.bad).length
  const ready = v.compared.length > 0 && v.switches > 0
  return (
    <section className="card">
      <div className="card-head">
        <h2>VLANs: firewall against switches</h2>
        {ready && <span className={`badge ${bad ? 'bad' : 'good'}`}>{bad ? <><TriangleAlert size={13} aria-hidden /> {bad} {bad === 1 ? 'mismatch' : 'mismatches'}</> : <><Check size={13} aria-hidden /> They match</>}</span>}
      </div>
      {ready ? <p className="hint">{v.compared.join(' and ')} compared with {v.switches} {v.switches === 1 ? 'switch' : 'switches'}, as they were last read.</p> : (
        <div className="todo"><div><span>{v.silent.length && v.switches ? `${v.silent.join(' and ')} answered, but didn’t tell its VLAN numbers, so there is nothing to compare.`
          : `Not compared yet: LabMap has to read ${v.compared.length || v.silent.length ? 'a switch' : v.switches ? 'the firewall' : 'the firewall and a switch'} over SNMP first.`}</span>
          <button onClick={enter}>Enter community</button></div></div>
      )}
      {v.found.length > 0 && <ul className="findings">{v.found.map((f) => (
        <li key={f.text} className={f.bad ? 'bad' : ''}>
          {f.bad ? <TriangleAlert size={16} aria-label="Mismatch" /> : <Info size={16} aria-label="Good to know" />}
          <span>{f.text}</span>
          {lab.devices.some((d) => d.id === f.device) && <button onClick={() => find(f.device)}>Show</button>}
        </li>
      ))}</ul>}
    </section>
  )
}

const CHANGES: [Change['kind'], string, string][] = [['network', 'Subnets, VLANs and cables', ''], ['new', 'New devices', 'good'], ['gone', 'Not there any more', 'bad'], ['moved', 'Other address', ''], ['back', 'Back again', 'good']]
const SHOWN = 6

function Changes({ history }: { history: MapChanges[] }) {
  const [at, setAt] = useState<number | null>(null)
  const when = (t: number) => new Date(t * 1000).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })
  const n = (h: MapChanges) => { const c = h.changes.length + h.more; return c ? `${c} ${c === 1 ? 'change' : 'changes'}` : 'no changes' }
  const m = history.find((h) => h.at === at) ?? history[0]
  return (
    <section className="card">
      <div className="card-head">
        <h2>What changed</h2>
        {history.length > 1 && (
          <select aria-label="Mapping" value={m.at} onChange={(e) => setAt(Number(e.target.value))}>
            {history.map((h) => <option key={h.at} value={h.at}>{when(h.at)}: {n(h)}</option>)}
          </select>
        )}
      </div>
      {!m ? <p className="hint">Nothing to compare with yet. From the next mapping on, this shows what is new, gone or different.</p> : <>
        <p className="hint">{m.changes.length ? 'Compared with' : 'Nothing changed since'} {when(m.since)}.</p>
        {CHANGES.map(([kind, title, tone]) => {
          const list = m.changes.filter((c) => c.kind === kind)
          return list.length > 0 && (
            <div key={`${m.at} ${kind}`}>
              <h3><span className={`badge ${tone}`}>{list.length}</span> {title}</h3>
              <ChangeList list={list.slice(0, SHOWN)} />
              {list.length > SHOWN && <details><summary>{list.length - SHOWN} more</summary><ChangeList list={list.slice(SHOWN)} /></details>}
            </div>
          )
        })}
        {m.more > 0 && <p className="hint">And {m.more} more changes that were not kept.</p>}
      </>}
    </section>
  )
}

function ChangeList({ list }: { list: Change[] }) {
  const { lab, find } = useStore()
  return (
    <ul className="changed">{list.map((c, i) => (
      <li key={i}>
        {c.type && <KindIcon kind={c.type} size={16} />}
        {lab.devices.some((d) => d.id === c.device) ? <button className="text" onClick={() => find(c.device)}>{c.text}</button> : <span>{c.text}</span>}
        {c.ip && <code>{c.ip}</code>}
      </li>
    ))}</ul>
  )
}

function Step({ n }: { n: TreeNode }) {
  const { find } = useStore()
  const vlan = n.mode === 'trunk' ? ['Trunk', n.untagged && `native ${n.untagged}`, n.tagged.length && `VLAN ${n.tagged.join(' ')}`].filter(Boolean).join(', ') : n.untagged ? `VLAN ${n.untagged}` : ''
  const line = (
    <>
      {n.port && <span className="way-port" title="Port on the device above">{n.port}</span>}
      <KindIcon kind={n.kind} size={16} />
      {n.id ? <button className="text" onClick={(e) => { e.preventDefault(); find(n.id) }}>{n.name}</button> : <span>{n.name}</span>}
      {(n.ip || n.mac) && <code>{n.ip || n.mac}</code>}
      {n.own_port && <span className="hint">arrives at {n.own_port}</span>}
      {vlan && <span className="way-vlan">{vlan}</span>}
      {n.more > 0 && <span className="hint">and {n.more} more on this port</span>}
    </>
  )
  if (!n.children.length) return <li><div className="way-line">{line}</div></li>
  return (
    <li>
      <details open>
        <summary className="way-line">{line}</summary>
        <ul>{n.children.map((c, i) => <Step key={c.id || `${c.port} ${c.mac} ${i}`} n={c} />)}</ul>
      </details>
    </li>
  )
}
