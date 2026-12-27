import { Check, Info, MonitorSmartphone, Network, Play, Radar, RefreshCw, Square, Tags, TriangleAlert, Waypoints } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react'
import { api, type Change, type Host, type MapChanges, type Survey, type TreeNode, type VlanCheck } from './api'
import { KindIcon } from './icons'
import { Infra } from './Infra'
import { inSubnet, KINDS, subnetRange, typeLabel } from './model'
import { useStore } from './store'

const STEPS = { scan: 'Looking for subnets and devices', ask: 'Asking the devices which of them are switches and firewalls', read: 'Reading ports, VLANs and cables from the switches' }

/** The whole network on one page: its subnets, its VLANs, and the way from the internet down to every device. */
export function Overview() {
  const { lab, rev, save, syncs, statuses, setView, find } = useStore()
  const [survey, setSurvey] = useState<Survey | null>(null)
  const [hosts, setHosts] = useState<Host[]>([])
  const [community, setCommunity] = useState('')
  const [error, setError] = useState('')
  const [open, setOpen] = useState(false)
  const [tab, setTab] = useState<'lans' | 'vlans' | 'way'>('lans')

  const refresh = useCallback(async () => {
    try {
      const [s, h, sync] = await Promise.all([api.survey(), api.discovered(), api.sync()])
      setSurvey(s)
      setHosts(h)
      setError('')
      await useStore.getState().applySync(sync)
    } catch (e) {
      setError((e as Error).message)
    }
  }, [])
  // A new revision is a change in the diagram, or something read from a switch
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

  const vlans = useMemo(() => lab.networks.filter((n) => n.vlan !== null).sort((a, b) => a.vlan! - b.vlan!).map((n) => {
    const on = lab.devices.filter((d) => d.kind === 'switch').map((d) => ({
      name: d.name, access: d.ports.filter((p) => p.mode === 'access' && p.untagged === n.id).length,
      trunk: d.ports.filter((p) => p.mode === 'trunk' && (p.untagged === n.id || p.tagged.includes(n.id))).length,
    })).filter((d) => d.access || d.trunk)
    return { n, on, access: on.reduce((s, d) => s + d.access, 0), trunk: on.reduce((s, d) => s + d.trunk, 0) }
  }), [lab])

  if (!survey) return <main className="page"><h1>Overview</h1>{error ? <p className="error" role="alert">{error}</p> : <p className="hint">Loading…</p>}</main>
  const { subnets, scan, tree } = survey
  // Seen in the last scan of its subnet, or not any more
  const inside = subnets.map((s) => {
    const all = hosts.filter((h) => inSubnet(h.ip, s.cidr))
    return { s, all, online: s.scanned === null ? all : all.filter((h) => h.last_seen >= s.scanned!) }
  })
  const online = new Set(inside.flatMap((x) => x.online.map((h) => h.id))).size
  const switches = lab.devices.filter((d) => d.kind === 'switch')
  const read = switches.filter((d) => syncs[d.id]?.read).length
  const lone = tree.roots.filter((n) => !n.children.length && n.kind !== 'internet')
  const mapped = survey.at !== null || subnets.length > 0
  const busiest = inside.map((x) => ({ label: x.s.name || lab.networks.find((n) => n.vlan !== null && n.vlan === x.s.vlan)?.name || x.s.cidr, n: x.online.length })).filter((x) => x.n).sort((a, b) => b.n - a.n)
  const known = (h: Host) => lab.devices.find((d) => (h.mac && d.mac === h.mac) || d.ip === h.ip || d.addresses.includes(h.ip))
  const kinds = new Map<string, number>()
  for (const h of inside.flatMap((x) => x.online)) {
    const d = known(h)
    // The gateways are the firewall again
    if (d?.addresses.includes(h.ip)) continue
    const label = d ? typeLabel(lab, d) : KINDS[h.kind].label
    kinds.set(label, (kinds.get(label) ?? 0) + 1)
  }
  const down = lab.devices.filter((d) => statuses[d.id]?.up === false)
  const todo: { bad?: boolean; text: string; button: string; go: () => void }[] = []
  if (down.length) todo.push({ bad: true, text: down.length === 1 ? `${down[0].name} doesn’t answer` : `${down.length} devices don’t answer: ${down.slice(0, 3).map((d) => d.name).join(', ')}${down.length > 3 ? '…' : ''}`, button: 'Show', go: () => (down.length === 1 ? find(down[0].id) : setView('inventory')) })
  if (switches.length > read) todo.push({ text: `${switches.length - read} of ${switches.length} switches are not read, so their ports, VLANs and cables are missing`, button: 'Enter community', go: () => setOpen(true) })
  const noVlan = subnets.filter((s) => s.vlan === null && !lab.networks.some((n) => n.subnet === s.cidr && n.vlan !== null)).length
  if (noVlan) todo.push({ text: `The VLAN of ${noVlan} ${noVlan === 1 ? 'subnet is' : 'subnets is'} not known`, button: 'See them', go: () => setTab('lans') })
  if (tree.unplaced) todo.push({ text: `${tree.unplaced} ${tree.unplaced === 1 ? 'device was' : 'devices were'} found, but ${tree.unplaced === 1 ? 'is' : 'are'} not in your diagram`, button: 'Discover', go: () => setView('discover') })

  const tiles = [
    { Icon: Waypoints, n: subnets.length, label: 'Subnets', more: `${subnets.filter((s) => s.gateway).length} with a gateway` },
    { Icon: Tags, n: vlans.length, label: 'VLANs', more: vlans.length ? `${vlans.filter((v) => v.access || v.trunk).length} in use on ports` : 'Known once a switch is read' },
    { Icon: Network, n: switches.length, label: 'Switches', more: switches.length ? `${read} read over SNMP` : 'None found yet' },
    { Icon: MonitorSmartphone, n: online, label: 'Devices online', more: `${hosts.length - online} seen before` },
  ]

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
      {!running && survey.unread.length > 0 && (
        <p className="note">Looks like network equipment, but didn’t answer over SNMP: {survey.unread.map((u) => `${u.name || 'Unknown'} (${u.ip})`).join(', ')}</p>
      )}

      {mapped && (
        <>
          <dl className="tiles">
            {tiles.map(({ Icon, n, label, more }) => (
              <div key={label}><Icon size={22} strokeWidth={1.6} aria-hidden /><dt>{label}</dt><dd>{n}</dd><dd className="tile-more">{more}</dd></div>
            ))}
          </dl>

          <section className="map-card">
            <div className="map-head">
              <h2>Your infrastructure</h2>
              <ul className="legend">
                <li><svg width="26" height="8" aria-hidden><path d="M3 4H23" className="infra-data still" /></svg> Data, Mbit/s at the last check</li>
                <li><svg width="26" height="8" aria-hidden><path d="M2 4H24" className="legend-dash" /></svg> Standby or guess</li>
                {vlans.length > 0 && <li>Press a VLAN to follow it</li>}
              </ul>
            </div>
            <Infra roots={tree.roots} subnets={subnets} hosts={hosts} />
          </section>

          <div className="cards two">
            <VlanCard check={survey.vlans} enter={() => { setOpen(true); window.scrollTo({ top: 0 }) }} />
            <Changes history={survey.history} />
          </div>

          <div className="cards">
            <section className="card">
              <h2>Needs attention</h2>
              {todo.length ? <ul className="todo">{todo.map((t) => <li key={t.text} className={t.bad ? 'bad' : ''}><span>{t.text}</span><button onClick={t.go}>{t.button}</button></li>)}</ul>
                : <p className="hint"><i className="dot up" /> Everything is known and answers.</p>}
            </section>
            <Bars title="Busiest LANs" unit="devices online" rows={busiest} />
            <Bars title="What is on the network" unit="online" rows={[...kinds].map(([label, n]) => ({ label, n })).sort((a, b) => b.n - a.n)} />
          </div>

          <section>
            <div className="tabs" role="tablist" aria-label="Details">
              {([['lans', `Subnets (${subnets.length})`], ['vlans', `VLANs (${vlans.length})`], ['way', 'From start to end']] as const).map(([id, label]) => (
                <button key={id} role="tab" aria-selected={tab === id} onClick={() => setTab(id)}>{label}</button>
              ))}
            </div>
            <div role="tabpanel" className="tab-panel">
              {tab === 'lans' && <div className="table-wrap">
            <table>
              <thead><tr><th>Subnet</th><th>Addresses</th><th>Gateway</th><th>VLAN</th><th>Devices</th><th>How it was found</th></tr></thead>
              <tbody>
                {inside.map(({ s, all, online }) => {
                  const net = lab.networks.find((n) => n.subnet === s.cidr) ?? (s.vlan === null ? undefined : lab.networks.find((n) => n.vlan === s.vlan))
                  const vlan = s.vlan ?? net?.vlan
                  return (
                    <tr key={s.cidr}>
                      <td className="mono">{s.cidr}{!s.sure && <small>size is a guess</small>}</td>
                      <td className="mono">{subnetRange(s.cidr)}</td>
                      <td className="mono">{s.gateway || '–'}{(() => { const d = s.gateway && lab.devices.find((x) => x.ip === s.gateway || x.addresses.includes(s.gateway)); return d && d.name !== s.gateway ? <small>on {d.name}</small> : null })()}</td>
                      <td>{vlan ? <>{net && <i className="swatch" style={{ background: net.color }} />} {vlan}{net && net.name !== `VLAN ${vlan}` && <small>{net.name}</small>}</> : 'Not known'}</td>
                      <td>{s.scanned === null && !all.length ? 'Not scanned' : <>{online.length} online{all.length > online.length && <small>{all.length - online.length} seen before</small>}</>}</td>
                      <td>{s.how}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
              </div>}
              {tab === 'vlans' && (vlans.length === 0 ? <p className="hint">The switches know the VLANs. Enter their SNMP community and map again.</p> : <div className="table-wrap">
            <table>
              <thead><tr><th>VLAN ID</th><th>Name</th><th>Subnet</th><th>Access ports</th><th>Trunk ports</th><th>On</th></tr></thead>
              <tbody>
                {vlans.map(({ n, on, access, trunk }) => (
                  <tr key={n.id}>
                    <td><i className="swatch" style={{ background: n.color }} /> <b>{n.vlan}</b></td>
                    <td>{n.name}</td>
                    <td className="mono">{n.subnet || subnets.filter((s) => s.vlan === n.vlan).map((s) => s.cidr).join(', ') || '–'}</td>
                    <td>{access}</td><td>{trunk}</td>
                    <td>{on.map((d) => d.name).join(', ') || 'No port'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
              </div>)}
              {tab === 'way' && (tree.roots.length === 0 ? <p className="hint">Nothing is mapped yet.</p> : <>
          <p className="hint">Where data comes in is at the top. Every step to the right is one cable further, with the port it goes through. A line without anything below it is an end.</p>
          <ul className="way">{tree.roots.filter((n) => n.children.length || n.kind === 'internet').map((n) => <Step key={n.id} n={n} />)}</ul>
          {lone.length > 0 && (
            <details className="lone">
              <summary>{lone.length} {lone.length === 1 ? 'device' : 'devices'} whose cables are not known yet</summary>
              <p className="hint">LabMap learns the cables when it can read the switches over SNMP. You can also draw them in the diagram.</p>
              <ul className="way">{lone.map((n) => <Step key={n.id} n={n} />)}</ul>
            </details>
          )}
          {tree.unplaced > 0 && <p className="hint">{tree.unplaced} more {tree.unplaced === 1 ? 'device was' : 'devices were'} found, but no switch told the port. <button className="text" onClick={() => setView('discover')}>See them under Discover</button></p>}
              </>)}
            </div>
          </section>
        </>
      )}
    </main>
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

/** The largest first; the rest in one line. */
function Bars({ title, unit, rows }: { title: string; unit: string; rows: { label: string; n: number }[] }) {
  const shown = rows.slice(0, 7), rest = rows.slice(7)
  const most = Math.max(1, ...rows.map((r) => r.n))
  return (
    <section className="card">
      <h2>{title} <small className="hint">{unit}</small></h2>
      {rows.length ? <ul className="bars">{shown.map((r) => <li key={r.label}><span title={r.label}>{r.label}</span><i><b style={{ width: `${(r.n / most) * 100}%` }} /></i><em>{r.n}</em></li>)}</ul> : <p className="hint">Nothing is online.</p>}
      {rest.length > 0 && <p className="hint">{rest.length} more with {rest.reduce((s, r) => s + r.n, 0)}</p>}
    </section>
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
