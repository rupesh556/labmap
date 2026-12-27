import { ArrowUp, ChevronDown, Pencil, Plus, RefreshCw, Unplug, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { api, type Seen, type Sync } from './api'
import { JackShape, KindIcon } from './icons'
import {
  addNetwork, cablesLost, findPort, linkAt, netLabel, pickPorts, portRanges, setMode, setTagged, setUntagged, setWiredPorts, typeLabel,
  speedLabel, SPEEDS, type Device, type End, type Lab, type Network, type Port, type PortMode, type PortPlan,
} from './model'
import { isSynced, useStore } from './store'

/** The switch's front: odd ports above even ones, as on the real thing. Shared by the Ports view and the racks. */
export function portRows(d: Device): { copper: Port[]; sfp: Port[]; two: boolean } {
  const copper = d.ports.filter((p) => p.type === 'rj45')
  return { copper, sfp: d.ports.filter((p) => p.type === 'sfp'), two: copper.length > 12 }
}

export const portColor = (lab: Lab, p: Port) => (p.mode === 'trunk' ? 'var(--trunk)' : lab.networks.find((n) => n.id === p.untagged)?.color ?? 'var(--neutral)')

/** The device on the other end of the cable in this port. */
export function peerOf(lab: Lab, d: Device, p: Port): { device: Device; port: Port } | undefined {
  const link = linkAt(lab, { device: d.id, port: p.id })
  const e = link && (link.a.device === d.id ? link.b : link.a)
  const device = e && lab.devices.find((x) => x.id === e.device)
  return device && { device, port: findPort(lab, e)! }
}

/** What stands around a socket: its number, its VLANs and what is plugged in. */
export function PortText({ port, peer, lab }: { port: Port; peer?: string; lab: Lab }) {
  const vlans = lab.networks.filter((n) => n.id === port.untagged || port.tagged.includes(n.id))
  return (
    <>
      <span className={`port-name ${port.uplink ? 'uplink' : ''}`}>{port.uplink && '↑'}{port.name}</span>
      <span className="tags">{vlans.slice(0, 6).map((n) => <i key={n.id} style={{ background: n.color }} />)}</span>
      <span className="port-peer">{peer}</span>
    </>
  )
}

export function MiniPorts({ d, lab }: { d: Device; lab: Lab }) {
  const { copper, sfp, two } = portRows(d)
  return (
    <span className={`mini ${two ? 'two' : ''}`} aria-hidden>
      {[...copper, ...sfp].map((p) => (
        <i key={p.id} className={`${p.mode} ${linkAt(lab, { device: d.id, port: p.id }) ? 'used' : ''}`} style={{ '--net': lab.networks.find((n) => n.id === p.untagged)?.color ?? 'var(--neutral)' } as React.CSSProperties}>
          {p.uplink && <ArrowUp size={7} strokeWidth={4} />}
        </i>
      ))}
    </span>
  )
}

const wired = (d: Device) => d.ports.filter((p) => p.type !== 'wifi')
const names = (d: Device, f: (p: Port) => boolean) => portRanges(d.ports.filter(f).map((p) => p.name))

export function PortsView() {
  const { lab, selected, select, syncs, conflicts } = useStore()
  const withPorts = lab.devices.filter((d) => !d.parent && (d.kind === 'switch' || wired(d).length > 0))
  const switches = withPorts.filter((d) => d.kind === 'switch')
  const others = withPorts.filter((d) => d.kind !== 'switch')
  const chosen = selected?.type === 'device' ? withPorts.find((d) => d.id === selected.id)?.id : undefined
  // Picking a cable opens it beside the page; the page itself stays where it is
  const [page, setPage] = useState<string | null>(chosen ?? null)
  useEffect(() => { if (chosen) setPage(chosen) }, [chosen])
  const device = withPorts.find((d) => d.id === page) ?? (switches.length > 1 ? undefined : switches[0] ?? others[0])

  // One port needs no list of its own, but the device that is open is always there
  const listed = others.filter((d) => wired(d).length > 1 || d.id === device?.id)
  if (!withPorts.length)
    return (
      <main className="page">
        <h1>Ports</h1>
        <p className="hint">Add a switch under Inventory first. Its ports, VLANs, trunks and uplinks are set here.</p>
      </main>
    )
  const item = (d: Device) => (
    <button key={d.id} className="rail-item" aria-current={device?.id === d.id ? 'page' : undefined} onClick={() => select({ type: 'device', id: d.id })}>
      <span className="rail-name"><b>{d.name}</b>{syncs[d.id] ? <i className={`dot ${syncs[d.id].error ? 'down' : 'up'}`} title={syncs[d.id].error || (syncs[d.id].following ? 'Follows the real switch' : 'As it was last read')} /> : null}</span>
      <small>{[d.model || typeLabel(lab, d), `${wired(d).length} ${wired(d).length === 1 ? 'port' : 'ports'}`].join(' · ')}</small>
      {d.kind === 'switch' && <MiniPorts d={d} lab={lab} />}
    </button>
  )
  return (
    <>
      <nav className="rail" aria-label="Devices with ports">
        {switches.length > 1 && (
          <button className="rail-item" aria-current={!device ? 'page' : undefined} onClick={() => { setPage(null); select(null) }}>
            <span className="rail-name"><b>All switches</b>{conflicts.length > 0 && <em>{conflicts.length}</em>}</span>
            <small>Cables and VLANs between them</small>
          </button>
        )}
        {switches.map(item)}
        {listed.length > 0 && <h2>Other devices</h2>}
        {listed.map(item)}
      </nav>
      <main className="page">
        {device ? <DevicePorts key={device.id} d={device} lab={lab} sync={syncs[device.id]} /> : <Overview switches={switches} lab={lab} />}
      </main>
    </>
  )
}

/** Which switch is connected to which, port by port, and where each VLAN is. */
function Overview({ switches, lab }: { switches: Device[]; lab: Lab }) {
  const { select, conflicts } = useStore()
  const ids = new Set(switches.map((d) => d.id))
  const cables = lab.links.filter((l) => ids.has(l.a.device) && ids.has(l.b.device))
  const vlans = lab.networks.filter((n) => switches.some((d) => d.ports.some((p) => p.untagged === n.id || p.tagged.includes(n.id))))
  const end = (e: End) => {
    const p = findPort(lab, e)
    return (
      <>
        <button className="text" onClick={() => select({ type: 'device', id: e.device })}>{switches.find((d) => d.id === e.device)?.name}</button>
        <span className="port-tag">{p?.name}</span>
      </>
    )
  }
  return (
    <>
      <h1>All switches</h1>
      <section>
        <h2>Cables between switches</h2>
        {conflicts.map((c) => <p key={c} className="error" role="alert">{c}. Delete that cable to use the reported one.</p>)}
        {!cables.length && <p className="hint">No cables yet. Connect two switches under Inventory, or let LabMap follow both real switches and find the cable.</p>}
        <ul className="runs">
          {cables.map((l) => {
            const [a, b] = [findPort(lab, l.a)!, findPort(lab, l.b)!]
            const carried = lab.networks.filter((n) => [a, b].every((p) => p.untagged === n.id || p.tagged.includes(n.id)))
            return (
              <li key={l.id}>
                <span className="run-end">{end(l.a)}</span>
                <button className={`run ${a.mode === 'trunk' || b.mode === 'trunk' ? 'trunk' : ''}`} onClick={() => select({ type: 'link', id: l.id })} aria-label="Open this cable" title="Open this cable">
                  <span>{speedLabel(Math.min(a.speed, b.speed))}{l.lacp && ' LACP'}</span>
                </button>
                <span className="run-end">{end(l.b)}</span>
                <small>{carried.length ? `VLAN ${carried.map((n) => n.vlan ?? n.name).join(', ')}` : 'No shared VLAN'} · {l.auto ? 'found automatically' : 'drawn by hand'}</small>
              </li>
            )
          })}
        </ul>
      </section>
      {vlans.length > 0 && (
        <section>
          <h2>VLANs on each switch</h2>
          <div className="table-wrap">
            <table className="matrix">
              <thead><tr><th>VLAN</th>{switches.map((d) => <th key={d.id}>{d.name}</th>)}</tr></thead>
              <tbody>
                {vlans.map((n) => (
                  <tr key={n.id}>
                    <th scope="row"><i className="swatch" style={{ background: n.color }} /> {netLabel(n)}</th>
                    {switches.map((d) => {
                      const [plain, tagged] = [names(d, (p) => p.untagged === n.id), names(d, (p) => p.tagged.includes(n.id))]
                      return <td key={d.id} className="mono">{plain || (!tagged && '–')}{tagged && <small>tagged {tagged}</small>}</td>
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </>
  )
}

type Filter = 'all' | 'used' | 'trunk' | 'free'

function DevicePorts({ d, lab, sync }: { d: Device; lab: Lab; sync?: Sync }) {
  const { change, setView, select } = useStore.getState()
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [filter, setFilter] = useState<Filter>('all')
  const last = useRef<string | null>(null)
  const chosen = d.ports.filter((p) => picked.has(p.id))
  const editPorts = (ids: string[], f: (p: Port) => void) =>
    change((l) => { for (const id of ids) { const p = findPort(l, { device: d.id, port: id }); if (p) f(p) } })

  const inUse = (p: Port) => !!linkAt(lab, { device: d.id, port: p.id }) || (p.ifindex !== null && !!(sync?.up[p.ifindex] || sync?.seen[p.ifindex]))
  const shown: Record<Filter, Port[]> = { all: d.ports, used: d.ports.filter(inUse), trunk: d.ports.filter((p) => p.mode === 'trunk'), free: d.ports.filter((p) => !inUse(p)) }
  const rows = shown[filter]

  function pick(id: string, range: boolean) {
    const next = new Set(picked)
    const from = d.ports.findIndex((p) => p.id === last.current)
    const to = d.ports.findIndex((p) => p.id === id)
    if (range && from >= 0) for (const p of d.ports.slice(Math.min(from, to), Math.max(from, to) + 1)) next.add(p.id)
    else if (!next.delete(id)) next.add(id)
    last.current = id
    setPicked(next)
  }

  const all = rows.length > 0 && rows.every((p) => picked.has(p.id))
  const facts = [d.model, d.ip].filter(Boolean).join(' · ')
  return (
    <>
      <div className="page-head">
        <div><h1>{d.name}</h1>{facts && <p className="hint">{facts}</p>}</div>
        <button onClick={() => { select({ type: 'device', id: d.id }); setView('inventory') }}><Pencil size={14} aria-hidden /> Edit device</button>
      </div>
      {d.ports.length > 0 && <Front d={d} lab={lab} picked={picked} onPick={pick} sync={sync} />}
      {(sync || d.kind === 'switch' || d.kind === 'router') && <SwitchLink d={d} sync={sync} />}
      {!sync?.following && (
        <details className="more" open={!d.ports.length}>
          <summary>Number of ports</summary>
          <Size d={d} lab={lab} />
        </details>
      )}
      {d.ports.length > 0 && (
        <>
          <Vlans d={d} lab={lab} />
          <section className="port-list">
            <h2>Ports</h2>
            <div className="port-tools">
              <div className="sizes" role="group" aria-label="Which ports to list">
                {([['all', 'All'], ['used', 'In use'], ['trunk', 'Trunk'], ['free', 'Free']] as const).map(([id, label]) => (
                  <button key={id} aria-pressed={filter === id} onClick={() => setFilter(id)}>{label} <small>{shown[id].length}</small></button>
                ))}
              </div>
              <PickByName d={d} chosen={chosen} onPicked={(ids) => setPicked(new Set(ids))} />
            </div>
            {chosen.length > 0 && <Bulk lab={lab} chosen={chosen} locked={chosen.some((p) => isSynced(sync, p))} onClear={() => setPicked(new Set())} editPorts={editPorts} />}
            {rows.length === 0 ? <p className="hint">No such ports on this device.</p> : (
              <div className="table-wrap port-table">
                <table>
                  <thead>
                    <tr>
                      <th><input type="checkbox" aria-label="Select all listed ports" checked={all} onChange={() => setPicked(new Set(all ? [] : rows.map((p) => p.id)))} /></th>
                      <th>Port</th><th>Connected to</th><th>Mode</th><th>VLAN</th><th>Tagged VLANs</th><th>Speed</th><th>Uplink</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((p) => (
                      <Row key={p.id} p={p} d={d} lab={lab} locked={isSynced(sync, p)} seen={p.ifindex === null ? undefined : sync?.seen[p.ifindex]} up={p.ifindex === null ? undefined : sync?.up[p.ifindex]}
                        picked={picked.has(p.id)} onPick={(shift) => pick(p.id, shift)} edit={(f) => editPorts([p.id], f)} />
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
    </>
  )
}

function Front({ d, lab, picked, onPick, sync }: { d: Device; lab: Lab; picked: Set<string>; onPick: (id: string, range: boolean) => void; sync?: Sync }) {
  const lit = useStore((s) => s.lit)
  const [at, setAt] = useState<string | null>(null)
  const { copper, sfp, two } = portRows(d)
  const shown = d.ports.find((p) => p.id === at)
  const far = (p: Port) => {
    const peer = peerOf(lab, d, p)
    return peer && `${peer.device.name} port ${peer.port.name}`
  }
  const live = (p: Port) => (p.ifindex === null ? undefined : sync?.up[p.ifindex])
  function words(p: Port): string {
    const net = lab.networks.find((n) => n.id === p.untagged)
    const tags = lab.networks.filter((n) => p.tagged.includes(n.id)).map((n) => n.vlan ?? n.name)
    return [
      p.mode === 'trunk' ? 'Trunk' : 'Access', net && `VLAN ${netLabel(net)}`, tags.length && `tagged ${tags.join(', ')}`, speedLabel(p.speed), p.uplink && 'uplink',
      live(p) !== undefined && (live(p) ? 'link up' : 'no link'), far(p) ? `connected to ${far(p)}` : 'no cable drawn',
    ].filter(Boolean).join(' · ')
  }
  const jack = (p: Port) => (
    <button key={p.id} className={`port ${far(p) || live(p) ? 'used' : ''} ${lit && p.untagged !== lit && !p.tagged.includes(lit) ? 'faded' : ''}`}
      aria-pressed={picked.has(p.id)} aria-label={`Port ${p.name}: ${words(p)}`} style={{ '--jack': portColor(lab, p) } as React.CSSProperties}
      onClick={(e) => onPick(p.id, e.shiftKey)} onMouseEnter={() => setAt(p.id)} onMouseLeave={() => setAt(null)} onFocus={() => setAt(p.id)} onBlur={() => setAt(null)}>
      <span className="jack"><JackShape type={p.type} />{live(p) !== undefined && <i className={`lamp ${live(p) ? 'on' : ''}`} />}</span>
      <PortText port={p} peer={peerOf(lab, d, p)?.device.name} lab={lab} />
    </button>
  )
  return (
    <section className="front" aria-label={`Front of ${d.name}`}>
      <div className="front-scroll">
        <div className={two ? 'two-rows' : 'one-row'}>{copper.map(jack)}</div>
        {sfp.length > 0 && <div className={two && sfp.length > 1 ? 'two-rows' : 'one-row'}>{sfp.map(jack)}</div>}
      </div>
      {shown ? <p className="front-key"><span><b className="port-tag">{shown.name}</b> {words(shown)}</span></p> : (
        <p className="front-key">
          <span><i className="key" /> Free</span>
          <span><i className="key used" /> In use, in its VLAN's colour</span>
          <span><i className="key trunk" /> Trunk</span>
          <span><b className="up">↑</b> Uplink</span>
          {sync && <span><i className="lamp on" /> Link up</span>}
          <span className="front-help">Point at a port for its details. Click to select it, Shift+click for a range.</span>
        </p>
      )}
    </section>
  )
}

function Vlans({ d, lab }: { d: Device; lab: Lab }) {
  const { toggleLit } = useStore.getState()
  const lit = useStore((s) => s.lit)
  const locked = useStore((s) => !!s.syncs[d.id]?.following)
  const used = lab.networks.filter((n) => d.ports.some((p) => p.untagged === n.id || p.tagged.includes(n.id)))
  return (
    <section className="vlans">
      <h2>VLANs <small className="hint">{used.length}</small></h2>
      {used.length === 0 && <p className="hint">No port is in a VLAN yet. {lab.networks.length ? 'Select ports below and set one.' : 'Add a VLAN, then select ports below and set it.'}</p>}
      <div className="vlan-list">
        {used.map((n) => {
          const [plain, tagged] = [names(d, (p) => p.untagged === n.id), names(d, (p) => p.tagged.includes(n.id))]
          return (
            <button key={n.id} className="vlan" aria-pressed={lit === n.id} title={lit === n.id ? 'Show all ports again' : 'Show its ports on the front'} style={{ '--net': n.color } as React.CSSProperties} onClick={() => toggleLit(n.id)}>
              <b>{netLabel(n)}</b>
              {plain && <span className="mono">{plain}</span>}
              {tagged && <span className="mono"><small>tagged</small> {tagged}</span>}
            </button>
          )
        })}
        {!locked && <NewVlan />}
      </div>
    </section>
  )
}

/** Selecting by typing: "1-12, 15". */
function PickByName({ d, chosen, onPicked }: { d: Device; chosen: Port[]; onPicked: (ids: string[]) => void }) {
  const text = portRanges(chosen.map((p) => p.name))
  const [typed, setTyped] = useState(text)
  const [error, setError] = useState('')
  useEffect(() => { setTyped(text); setError('') }, [text])
  function commit() {
    const r = pickPorts(d.ports, typed)
    if ('unknown' in r) return setError(`No port matches “${r.unknown}”`)
    setError('')
    onPicked(r.ids)
  }
  return (
    <label className="pick">
      <span>Select ports</span>
      <input className="mono" value={typed} placeholder={`${d.ports[0].name}, or a range`} aria-invalid={!!error} onChange={(e) => setTyped(e.target.value)} onBlur={commit}
        onKeyDown={(e) => { if (e.key === 'Enter') commit() }} />
      {error && <small className="error" role="alert">{error}</small>}
    </label>
  )
}

function Bulk({ lab, chosen, locked, onClear, editPorts }: {
  lab: Lab; chosen: Port[]; locked: boolean; onClear: () => void; editPorts: (ids: string[], f: (p: Port) => void) => void
}) {
  const apply = (f: (p: Port) => void) => editPorts(chosen.map((p) => p.id), f)
  /** A menu that does something to the chosen ports and springs back. */
  const menu = (label: string, options: [string, string][], act: (v: string) => void, off = locked) => (
    <select aria-label={label} value="" disabled={!options.length} hidden={off} onChange={(e) => act(e.target.value)}>
      <option value="">{label}</option>
      {options.map(([v, t]) => <option key={v} value={v}>{t}</option>)}
    </select>
  )
  const nets = lab.networks.map((n): [string, string] => [n.id, netLabel(n)])
  return (
    <section className="bulk" aria-label="Change the selected ports">
      <b>{chosen.length} {chosen.length === 1 ? 'port' : 'ports'}</b>
      <div className="bulk-actions">
        {menu('Set mode', [['access', 'Access'], ['trunk', 'Trunk']], (v) => apply((p) => setMode(p, v as PortMode)))}
        {menu('Set VLAN', [['none', 'None'], ...nets], (v) => apply((p) => setUntagged(p, v === 'none' ? null : v)))}
        {menu('Tag VLAN', nets, (v) => apply((p) => setTagged(p, v, true)))}
        {menu('Untag VLAN', nets.filter(([id]) => chosen.some((p) => p.tagged.includes(id))), (v) => apply((p) => setTagged(p, v, false)))}
        {menu('Set speed', SPEEDS.map((s): [string, string] => [String(s), speedLabel(s)]), (v) => apply((p) => { p.speed = Number(v) }))}
        {menu('Set uplink', [['yes', 'Uplink'], ['no', 'Not an uplink']], (v) => apply((p) => { p.uplink = v === 'yes' }), false)}
      </div>
      {locked && <span className="hint">The real switch decides the rest.</span>}
      <button className="icon" aria-label="Clear the selection" title="Clear the selection" onClick={onClear}><X size={15} /></button>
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

function Row({ p, d, lab, locked, seen, up, picked, onPick, edit }: {
  p: Port; d: Device; lab: Lab; locked: boolean; seen?: Seen; up?: boolean; picked: boolean; onPick: (shift: boolean) => void; edit: (f: (p: Port) => void) => void
}) {
  const link = linkAt(lab, { device: d.id, port: p.id })
  const far = link && (link.a.device === d.id ? link.b : link.a)
  const peer = far && lab.devices.find((x) => x.id === far.device)
  const net = lab.networks.find((n) => n.id === p.untagged)
  const [name, setName] = useState(p.name)
  useEffect(() => setName(p.name), [p.name])
  const rename = () => { const v = name.trim(); if (v && v !== p.name) edit((x) => { x.name = v }); else setName(p.name) }
  return (
    <tr className={picked ? 'on' : ''}>
      <td><input type="checkbox" aria-label={`Select port ${p.name}`} checked={picked} onChange={(e) => onPick((e.nativeEvent as MouseEvent).shiftKey)} /></td>
      <td><input className="mono port-label quiet" aria-label={`Name of port ${p.name}`} maxLength={20} value={name} onChange={(e) => setName(e.target.value)} onBlur={rename} onKeyDown={(e) => { if (e.key === 'Enter') rename() }} /></td>
      <td>
        {peer ? <button className="text peer" onClick={() => useStore.getState().select({ type: 'link', id: link!.id })}><KindIcon kind={peer.kind} size={15} /> {peer.name} <span className="port-tag">{findPort(lab, far!)?.name}</span></button>
          : !seen && <span className="hint">{up ? 'Link up, device unknown' : '–'}</span>}
        {seen && <small className="seen" title={seenText(seen)}>{seenText(seen)}</small>}
      </td>
      <td>
        {locked ? <span className={`mode ${p.mode}`}>{p.mode === 'trunk' ? 'Trunk' : 'Access'}</span> : (
          <select className="quiet" aria-label={`Mode of port ${p.name}`} value={p.mode} onChange={(e) => edit((x) => setMode(x, e.target.value as PortMode))}>
            <option value="access">Access</option><option value="trunk">Trunk</option>
          </select>
        )}
      </td>
      <td>
        <span className="with-swatch">
          {(net || !locked) && <i className="swatch" style={{ background: net?.color ?? 'transparent' }} />}
          {locked ? (net ? `${netLabel(net)}${p.mode === 'trunk' ? ' (native)' : ''}` : <span className="hint">–</span>) : (
            <select className="quiet" aria-label={`${p.mode === 'trunk' ? 'Native VLAN' : 'VLAN'} of port ${p.name}`} value={p.untagged ?? ''} onChange={(e) => edit((x) => setUntagged(x, e.target.value || null))}>
              <option value="">None</option>
              {lab.networks.map((n) => <option key={n.id} value={n.id}>{netLabel(n)}{p.mode === 'trunk' ? ' (native)' : ''}</option>)}
            </select>
          )}
        </span>
      </td>
      <td>{p.mode === 'trunk' ? <Tagged p={p} networks={lab.networks} locked={locked} edit={edit} /> : <span className="hint">–</span>}</td>
      <td>
        {p.type === 'wifi' ? <span className="hint">Wi-Fi</span> : locked ? speedLabel(p.speed) : (
          <select className="speed quiet" aria-label={`Speed of port ${p.name}`} value={p.speed} onChange={(e) => edit((x) => { x.speed = Number(e.target.value) })}>
            {SPEEDS.map((s) => <option key={s} value={s}>{speedLabel(s)}</option>)}
          </select>
        )}
      </td>
      <td><input type="checkbox" aria-label={`Port ${p.name} is an uplink`} checked={p.uplink} onChange={(e) => edit((x) => { x.uplink = e.target.checked })} /></td>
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
  const { applySync, notify, save, check } = useStore()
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

  const last = sync?.read ? `Last read ${new Date(sync.read * 1000).toLocaleString()}` : 'Not read yet'
  if (sync?.following)
    return (
      <section className={`switch-link ${sync.error ? 'bad' : ''}`}>
        <p role="status">
          <i className={`dot ${sync.error ? 'down' : 'up'}`} />
          {sync.error ? <span>Can't read the switch: {sync.error}</span> : <span>Follows the real switch. {check?.auto ? 'Changes made there appear here by themselves.' : 'Changes made there appear here at the next check.'}</span>}
          <small>{last}</small>
        </p>
        <button disabled={busy} onClick={() => void run(() => api.readSwitch(d.id))}><RefreshCw size={14} aria-hidden /> Read now</button>
        <button disabled={busy} onClick={() => void run(() => api.disconnectSwitch(d.id))}><Unplug size={14} aria-hidden /> Stop following</button>
      </section>
    )
  if (!open)
    return (
      <section className="switch-link">
        <p>{sync ? <><span>Not followed any more. Everything stays as it was.</span> <small>{last}</small></> : 'Is this a managed switch? LabMap can read its ports and VLANs, and what is plugged in where.'}</p>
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
