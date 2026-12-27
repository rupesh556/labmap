import { ArrowUp, Cable, ChevronDown, Plus, RefreshCw, Unplug } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { api, type Seen, type Sync } from './api'
import {
  addNetwork, cablesLost, findPort, linkAt, netLabel, pickPorts, portRanges, setMode, setTagged, setUntagged, setWiredPorts,
  speedLabel, SPEEDS, type Device, type End, type Lab, type Network, type Port, type PortMode, type PortPlan,
} from './model'
import { isSynced, useStore } from './store'

/** The switch's front: odd ports above even ones, as on the real thing. Shared by the Ports view and the racks. */
export function portRows(d: Device): { copper: Port[]; sfp: Port[]; two: boolean } {
  const copper = d.ports.filter((p) => p.type === 'rj45')
  return { copper, sfp: d.ports.filter((p) => p.type === 'sfp'), two: copper.length > 12 }
}

export function PortsView() {
  const { lab, selected, select, syncs } = useStore()
  const withPorts = lab.devices.filter((d) => !d.parent && (d.kind === 'switch' || d.ports.some((p) => p.type !== 'wifi')))
  const ordered = [...withPorts].sort((a, b) => Number(b.kind === 'switch') - Number(a.kind === 'switch'))
  const device = withPorts.find((d) => d.id === selected?.id) ?? ordered[0]

  if (!device)
    return (
      <main className="page">
        <h1>Ports</h1>
        <p className="hint">Add a switch in the diagram first. Its ports, VLANs, trunks and uplinks are set here.</p>
      </main>
    )
  return (
    <main className="page">
      <div className="page-head">
        <h1>Ports</h1>
        <label className="field device-pick">
          <span>Device</span>
          <select value={device.id} onChange={(e) => select({ type: 'device', id: e.target.value })}>
            {ordered.map((d) => <option key={d.id} value={d.id}>{d.name}{d.ip && ` (${d.ip})`}</option>)}
          </select>
        </label>
      </div>
      <SwitchCables lab={lab} />
      <DevicePorts key={device.id} d={device} lab={lab} sync={syncs[device.id]} />
    </main>
  )
}

function DevicePorts({ d, lab, sync }: { d: Device; lab: Lab; sync?: Sync }) {
  const { change } = useStore.getState()
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const last = useRef<string | null>(null)
  const chosen = d.ports.filter((p) => picked.has(p.id))
  const editPorts = (ids: string[], f: (p: Port) => void) =>
    change((l) => { for (const id of ids) { const p = findPort(l, { device: d.id, port: id }); if (p) f(p) } })

  function pick(id: string, range: boolean) {
    const next = new Set(picked)
    const from = d.ports.findIndex((p) => p.id === last.current)
    const to = d.ports.findIndex((p) => p.id === id)
    if (range && from >= 0) for (const p of d.ports.slice(Math.min(from, to), Math.max(from, to) + 1)) next.add(p.id)
    else if (!next.delete(id)) next.add(id)
    last.current = id
    setPicked(next)
  }

  const all = d.ports.length > 0 && chosen.length === d.ports.length
  return (
    <>
      <SwitchLink d={d} sync={sync} />
      {!sync && <Size d={d} lab={lab} />}
      {d.ports.length > 0 && (
        <>
          <Front d={d} lab={lab} picked={picked} onPick={pick} up={sync?.up} />
          <Summary d={d} lab={lab} />
          <Bulk d={d} lab={lab} chosen={chosen} locked={chosen.some((p) => isSynced(sync, p))} onPicked={(ids) => setPicked(new Set(ids))} editPorts={editPorts} />
          <div className="table-wrap port-table">
            <table>
              <thead>
                <tr>
                  <th><input type="checkbox" aria-label="Select all ports" checked={all} onChange={() => setPicked(new Set(all ? [] : d.ports.map((p) => p.id)))} /></th>
                  <th>Port</th><th>Mode</th><th>VLAN</th><th>Tagged VLANs</th><th>Speed</th><th>Uplink</th><th>Connected to</th>
                </tr>
              </thead>
              <tbody>
                {d.ports.map((p) => (
                  <Row key={p.id} p={p} d={d} lab={lab} locked={isSynced(sync, p)} seen={p.ifindex === null ? undefined : sync?.seen[p.ifindex]} picked={picked.has(p.id)} onPick={(shift) => pick(p.id, shift)} edit={(f) => editPorts([p.id], f)} />
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </>
  )
}

function Front({ d, lab, picked, onPick, up }: { d: Device; lab: Lab; picked: Set<string>; onPick: (id: string, range: boolean) => void; up?: Record<string, boolean> }) {
  const { copper, sfp, two } = portRows(d)
  const jack = (p: Port) => {
    const net = lab.networks.find((n) => n.id === p.untagged)
    const live = p.ifindex === null ? undefined : up?.[p.ifindex]
    const words = [
      `Port ${p.name}`, p.mode, net && netLabel(net), p.tagged.length && `${p.tagged.length} tagged`, p.uplink && 'uplink',
      live !== undefined && (live ? 'link up' : 'no link'),
    ].filter(Boolean).join(', ')
    return (
      <button key={p.id} className={`front-port ${p.type} ${p.mode}`} aria-pressed={picked.has(p.id)} aria-label={words} title={words}
        style={{ '--net': net?.color ?? '#566375' } as React.CSSProperties} onClick={(e) => onPick(p.id, e.shiftKey)}>
        {live !== undefined && <i className={`lamp ${live ? 'on' : ''}`} />}
        <span>{p.name}</span>
        {p.uplink && <ArrowUp size={11} strokeWidth={3} aria-hidden />}
      </button>
    )
  }
  return (
    <section className="front" aria-label={`Front of ${d.name}`}>
      <div className={`front-ports ${two ? 'two' : ''}`}>{copper.map(jack)}</div>
      {sfp.length > 0 && <div className={`front-ports sfp ${two && sfp.length > 1 ? 'two' : ''}`}>{sfp.map(jack)}</div>}
      <p className="front-key">
        <span><i className="key access" /> Access, in its VLAN's colour</span>
        <span><i className="key trunk" /> Trunk</span>
        <span><ArrowUp size={12} strokeWidth={3} aria-hidden /> Uplink</span>
        {up && <span><i className="lamp on" /> Link up</span>}
      </p>
    </section>
  )
}

function Summary({ d, lab }: { d: Device; lab: Lab }) {
  const wired = d.ports.filter((p) => p.type !== 'wifi')
  const names = (f: (p: Port) => boolean) => portRanges(d.ports.filter(f).map((p) => p.name))
  const used = lab.networks.filter((n) => d.ports.some((p) => p.untagged === n.id || p.tagged.includes(n.id)))
  const count = (f: (p: Port) => boolean) => wired.filter(f).length
  const facts: [string, number][] = [
    ['Ports', wired.length], ['VLANs', used.length], ['Access', count((p) => p.mode === 'access')], ['Trunk', count((p) => p.mode === 'trunk')],
    ['Uplink', count((p) => p.uplink)], ['No cable', count((p) => !linkAt(lab, { device: d.id, port: p.id }))],
  ]
  return (
    <section className="summary">
      <dl>{facts.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
      {used.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead><tr><th>VLAN</th><th>Untagged ports</th><th>Tagged ports</th></tr></thead>
            <tbody>
              {used.map((n) => (
                <tr key={n.id}>
                  <td><i className="swatch" style={{ background: n.color }} /> {netLabel(n)}</td>
                  <td className="mono">{names((p) => p.untagged === n.id) || '–'}</td>
                  <td className="mono">{names((p) => p.tagged.includes(n.id)) || '–'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}

function Bulk({ d, lab, chosen, locked, onPicked, editPorts }: {
  d: Device; lab: Lab; chosen: Port[]; locked: boolean; onPicked: (ids: string[]) => void; editPorts: (ids: string[], f: (p: Port) => void) => void
}) {
  const text = portRanges(chosen.map((p) => p.name))
  const [typed, setTyped] = useState(text)
  const [error, setError] = useState('')
  useEffect(() => { setTyped(text); setError('') }, [text])
  const apply = (f: (p: Port) => void) => editPorts(chosen.map((p) => p.id), f)
  const none = !chosen.length

  function commit() {
    const r = pickPorts(d.ports, typed)
    if ('unknown' in r) return setError(`No port matches “${r.unknown}”`)
    setError('')
    onPicked(r.ids)
  }
  /** A menu that does something to the chosen ports and springs back. */
  const menu = (label: string, options: [string, string][], act: (v: string) => void, off = locked) => (
    <select aria-label={label} value="" disabled={none || off || !options.length} onChange={(e) => act(e.target.value)}>
      <option value="">{label}</option>
      {options.map(([v, t]) => <option key={v} value={v}>{t}</option>)}
    </select>
  )
  const nets = lab.networks.map((n): [string, string] => [n.id, netLabel(n)])
  return (
    <section className="bulk" aria-label="Change several ports">
      <label className="field">
        <span>Ports to change{chosen.length > 0 && ` (${chosen.length} selected)`}</span>
        <input className="mono" value={typed} placeholder="1-12, 15" aria-invalid={!!error} onChange={(e) => setTyped(e.target.value)} onBlur={commit}
          onKeyDown={(e) => { if (e.key === 'Enter') commit() }} />
        {error && <small className="error" role="alert">{error}</small>}
      </label>
      <div className="bulk-actions">
        {menu('Set mode', [['access', 'Access'], ['trunk', 'Trunk']], (v) => apply((p) => setMode(p, v as PortMode)))}
        {menu('Set VLAN', [['none', 'None'], ...nets], (v) => apply((p) => setUntagged(p, v === 'none' ? null : v)))}
        {menu('Tag VLAN', nets, (v) => apply((p) => setTagged(p, v, true)))}
        {menu('Untag VLAN', nets.filter(([id]) => chosen.some((p) => p.tagged.includes(id))), (v) => apply((p) => setTagged(p, v, false)))}
        {menu('Set speed', SPEEDS.map((s): [string, string] => [String(s), speedLabel(s)]), (v) => apply((p) => { p.speed = Number(v) }))}
        {menu('Set uplink', [['yes', 'Uplink'], ['no', 'Not an uplink']], (v) => apply((p) => { p.uplink = v === 'yes' }), false)}
      </div>
      {!locked && <NewVlan />}
    </section>
  )
}

function NewVlan() {
  const { lab, change } = useStore()
  const [open, setOpen] = useState(false)
  const [vlan, setVlan] = useState('')
  const [name, setName] = useState('')
  const number = Number(vlan)
  const taken = lab.networks.find((n) => n.vlan === number)
  const ok = Number.isInteger(number) && number >= 1 && number <= 4094 && !taken
  function add(e: FormEvent) {
    e.preventDefault()
    if (!ok) return
    change((l) => { addNetwork(l, name.trim() || `VLAN ${number}`, number) })
    setVlan(''); setName(''); setOpen(false)
  }
  if (!open) return <button onClick={() => setOpen(true)}><Plus size={14} aria-hidden /> Add VLAN</button>
  return (
    <form className="new-vlan" onSubmit={add}>
      <label className="field"><span>VLAN number</span><input autoFocus inputMode="numeric" value={vlan} onChange={(e) => setVlan(e.target.value)} placeholder="10" /></label>
      <label className="field"><span>Name</span><input value={name} maxLength={100} onChange={(e) => setName(e.target.value)} placeholder="Office" /></label>
      <button className="primary" disabled={!ok}>Add</button>
      <button type="button" onClick={() => setOpen(false)}>Cancel</button>
      {vlan && !ok && <small className="error" role="alert">{taken ? `VLAN ${vlan} exists already: ${taken.name}` : 'Enter a number from 1 to 4094'}</small>}
    </form>
  )
}

const seenText = ({ count, names, neighbour }: Seen) =>
  neighbour ? `Neighbour: ${neighbour}` : `Seen: ${names.join(', ')}${count > names.length ? ` and ${count - names.length} more` : ''}`

/** Which switch is connected to which, port by port. */
function SwitchCables({ lab }: { lab: Lab }) {
  const { select, conflicts } = useStore()
  const isSwitch = (id: string) => lab.devices.find((d) => d.id === id)?.kind === 'switch'
  const cables = lab.links.filter((l) => isSwitch(l.a.device) && isSwitch(l.b.device))
  if (!cables.length && !conflicts.length) return null
  const end = (e: End) => (
    <><td><button className="text" onClick={() => select({ type: 'device', id: e.device })}>{lab.devices.find((d) => d.id === e.device)?.name}</button></td>
      <td className="mono">{findPort(lab, e)?.name}</td></>
  )
  return (
    <section className="switch-cables">
      <h2>Cables between switches</h2>
      {conflicts.map((c) => <p key={c} className="error" role="alert">{c}. Delete that cable to use the reported one.</p>)}
      {cables.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead><tr><th>Switch</th><th>Port</th><th>Switch</th><th>Port</th><th>Found</th></tr></thead>
            <tbody>{cables.map((l) => <tr key={l.id}>{end(l.a)}{end(l.b)}<td>{l.auto ? 'Automatically' : 'Drawn by hand'}{l.lacp && ', LACP'}</td></tr>)}</tbody>
          </table>
        </div>
      )}
    </section>
  )
}

function Row({ p, d, lab, locked, seen, picked, onPick, edit }: {
  p: Port; d: Device; lab: Lab; locked: boolean; seen?: Seen; picked: boolean; onPick: (shift: boolean) => void; edit: (f: (p: Port) => void) => void
}) {
  const link = linkAt(lab, { device: d.id, port: p.id })
  const far = link && (link.a.device === d.id ? link.b : link.a)
  const peer = far && lab.devices.find((x) => x.id === far.device)
  const [name, setName] = useState(p.name)
  useEffect(() => setName(p.name), [p.name])
  const rename = () => { const v = name.trim(); if (v && v !== p.name) edit((x) => { x.name = v }); else setName(p.name) }
  return (
    <tr className={picked ? 'on' : ''}>
      <td><input type="checkbox" aria-label={`Select port ${p.name}`} checked={picked} onChange={(e) => onPick((e.nativeEvent as MouseEvent).shiftKey)} /></td>
      <td><input className="mono port-label" aria-label={`Name of port ${p.name}`} maxLength={20} value={name} onChange={(e) => setName(e.target.value)} onBlur={rename} onKeyDown={(e) => { if (e.key === 'Enter') rename() }} /></td>
      <td>
        <select aria-label={`Mode of port ${p.name}`} disabled={locked} value={p.mode} onChange={(e) => edit((x) => setMode(x, e.target.value as PortMode))}>
          <option value="access">Access</option><option value="trunk">Trunk</option>
        </select>
      </td>
      <td>
        <span className="with-swatch">
          <i className="swatch" style={{ background: lab.networks.find((n) => n.id === p.untagged)?.color ?? 'transparent' }} />
          <select aria-label={`${p.mode === 'trunk' ? 'Native VLAN' : 'VLAN'} of port ${p.name}`} disabled={locked} value={p.untagged ?? ''} onChange={(e) => edit((x) => setUntagged(x, e.target.value || null))}>
            <option value="">None</option>
            {lab.networks.map((n) => <option key={n.id} value={n.id}>{netLabel(n)}{p.mode === 'trunk' ? ' (native)' : ''}</option>)}
          </select>
        </span>
      </td>
      <td>{p.mode === 'trunk' ? <Tagged p={p} networks={lab.networks} locked={locked} edit={edit} /> : <span className="hint">–</span>}</td>
      <td>
        {p.type === 'wifi' ? <span className="hint">Wi-Fi</span> : (
          <select className="speed" aria-label={`Speed of port ${p.name}`} disabled={locked} value={p.speed} onChange={(e) => edit((x) => { x.speed = Number(e.target.value) })}>
            {SPEEDS.map((s) => <option key={s} value={s}>{speedLabel(s)}</option>)}
          </select>
        )}
      </td>
      <td><input type="checkbox" aria-label={`Port ${p.name} is an uplink`} checked={p.uplink} onChange={(e) => edit((x) => { x.uplink = e.target.checked })} /></td>
      <td>
        {peer ? <button className="text" onClick={() => useStore.getState().select({ type: 'link', id: link!.id })}><Cable size={13} aria-hidden /> {peer.name}, {findPort(lab, far!)?.name}</button> : !seen && <span className="hint">No cable</span>}
        {seen && <small className="seen" title={seenText(seen)}>{seenText(seen)}</small>}
      </td>
    </tr>
  )
}

function Tagged({ p, networks, locked, edit }: { p: Port; networks: Network[]; locked: boolean; edit: (f: (p: Port) => void) => void }) {
  const tagged = networks.filter((n) => p.tagged.includes(n.id))
  const text = tagged.length ? tagged.map((n) => n.vlan ?? n.name).join(', ') : 'None'
  if (locked) return <span className="mono">{text}</span>
  return (
    <details className="tagged" onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) e.currentTarget.open = false }}>
      <summary aria-label={`Tagged VLANs of port ${p.name}: ${text}`}><span className="mono">{text}</span> <ChevronDown size={13} aria-hidden /></summary>
      {/* tabIndex keeps the focus inside when a label is clicked, so the list stays open */}
      <div tabIndex={-1}>
        {networks.filter((n) => n.id !== p.untagged).map((n) => (
          <label key={n.id} className="check">
            <input type="checkbox" checked={p.tagged.includes(n.id)} onChange={(e) => edit((x) => setTagged(x, n.id, e.target.checked))} />
            <i className="swatch" style={{ background: n.color }} /> {netLabel(n)}
          </label>
        ))}
        {!networks.some((n) => n.id !== p.untagged) && <p className="hint">Add a VLAN first.</p>}
      </div>
    </details>
  )
}

const SIZES = [5, 8, 16, 24, 48]

function Size({ d, lab }: { d: Device; lab: Lab }) {
  const now = { rj45: d.ports.filter((p) => p.type === 'rj45').length, sfp: d.ports.filter((p) => p.type === 'sfp').length }
  const [plan, setPlan] = useState<PortPlan>({ ...now, rj45Speed: 1000, sfpSpeed: 10000 })
  useEffect(() => setPlan((x) => ({ ...x, rj45: now.rj45, sfp: now.sfp })), [now.rj45, now.sfp])
  const lost = useMemo(() => cablesLost(lab, d, plan), [lab, d, plan])
  const number = (label: string, key: 'rj45' | 'sfp', max: number) => (
    <label className="field"><span>{label}</span>
      <input type="number" min={0} max={max} value={plan[key]} onChange={(e) => setPlan({ ...plan, [key]: Math.max(0, Math.min(max, Math.floor(Number(e.target.value)) || 0)) })} />
    </label>
  )
  const speed = (label: string, key: 'rj45Speed' | 'sfpSpeed') => (
    <label className="field"><span>{label}</span>
      <select value={plan[key]} onChange={(e) => setPlan({ ...plan, [key]: Number(e.target.value) })}>{SPEEDS.map((s) => <option key={s} value={s}>{speedLabel(s)}</option>)}</select>
    </label>
  )
  const same = plan.rj45 === now.rj45 && plan.sfp === now.sfp
  return (
    <section className="size" aria-label="Number of ports">
      <div className="sizes" role="group" aria-label="Common sizes">
        {SIZES.map((n) => <button key={n} aria-pressed={plan.rj45 === n} onClick={() => setPlan({ ...plan, rj45: n })}>{n} ports</button>)}
      </div>
      {number('RJ45 ports', 'rj45', 96)}{speed('Speed of new ones', 'rj45Speed')}{number('SFP ports', 'sfp', 32)}{speed('Speed of new ones', 'sfpSpeed')}
      <button className="primary" disabled={same} onClick={() => useStore.getState().change((l) => setWiredPorts(l, d.id, plan))}>Set ports</button>
      {lost > 0 && <p className="error" role="alert">This also removes {lost} {lost === 1 ? 'cable' : 'cables'} on the ports that go. Undo brings them back.</p>}
    </section>
  )
}

/** Reads the real switch over SNMP, so changes made there show up here by themselves. */
function SwitchLink({ d, sync }: { d: Device; sync?: Sync }) {
  const { applySync, notify, save } = useStore()
  const [open, setOpen] = useState(false)
  const [community, setCommunity] = useState('')
  const [busy, setBusy] = useState(false)

  async function run(call: () => ReturnType<typeof api.sync>) {
    setBusy(true)
    try {
      await applySync(await call())
      setOpen(false)
      setCommunity('')
    } catch (e) {
      notify((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  if (sync)
    return (
      <section className={`switch-link ${sync.error ? 'bad' : ''}`}>
        <p role="status">
          <i className={`dot ${sync.error ? 'down' : 'up'}`} />
          {sync.error ? <span>Can't read the switch: {sync.error}</span> : <span>Follows the real switch. Change VLANs on the switch and they appear here.</span>}
          <small>{sync.read ? `Last read ${new Date(sync.read * 1000).toLocaleTimeString()}` : 'Not read yet'}</small>
        </p>
        <button disabled={busy} onClick={() => void run(() => api.readSwitch(d.id))}><RefreshCw size={14} aria-hidden /> Read now</button>
        <button disabled={busy} onClick={() => void run(() => api.disconnectSwitch(d.id))}><Unplug size={14} aria-hidden /> Stop following</button>
      </section>
    )
  if (!open)
    return (
      <section className="switch-link">
        <p>Is this a managed switch? LabMap can read its ports and VLANs, and keep them up to date.</p>
        <button onClick={() => setOpen(true)}><RefreshCw size={14} aria-hidden /> Follow real switch</button>
      </section>
    )
  return (
    <form className="switch-link" onSubmit={(e) => { e.preventDefault(); void run(() => api.connectSwitch(d.id, community)) }}>
      <label className="field"><span>SNMP community (read-only)</span>
        <input type="password" autoComplete="off" autoFocus required maxLength={100} value={community} onChange={(e) => setCommunity(e.target.value)} />
      </label>
      <button className="primary" disabled={busy || !d.ip || save !== 'saved'}>{busy ? 'Reading…' : 'Connect'}</button>
      <button type="button" onClick={() => setOpen(false)}>Cancel</button>
      <p className="hint">
        {d.ip ? `Turn on SNMP v2c on the switch at ${d.ip} with a read-only community, and allow the computer LabMap runs on. ` : 'Enter the switch’s IP address in its details first. '}
        LabMap only reads. The switch's ports and VLANs replace what is drawn here; cables and uplink marks stay.
      </p>
    </form>
  )
}
