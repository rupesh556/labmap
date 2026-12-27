import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { api, type FoundNetwork, type Host, type ScanState } from './api'
import { KIND_LIST, KINDS, newDevice, type Device, type Kind } from './model'
import { useStore } from './store'

export function Discover() {
  const { lab, change, notify, select } = useStore()
  const [scan, setScan] = useState<ScanState | null>(null)
  const [hosts, setHosts] = useState<Host[]>([])
  const [range, setRange] = useState('')
  const [networks, setNetworks] = useState<FoundNetwork[]>([])
  const [kinds, setKinds] = useState<Record<number, Kind>>({})
  const [showHidden, setShowHidden] = useState(false)
  const [error, setError] = useState('')

  const refresh = useCallback(async () => {
    try {
      const [s, h] = await Promise.all([api.scan(), api.discovered()])
      setScan(s)
      setHosts(h)
      setRange((r) => r || s.cidr)
    } catch (e) {
      setError((e as Error).message)
    }
  }, [])
  useEffect(() => { void refresh() }, [refresh])
  useEffect(() => {
    api.networks().then((found) => {
      setNetworks(found)
      setRange((r) => r || (found[0]?.cidr ?? ''))
    }).catch((e: Error) => setError(e.message))
  }, [])
  const running = scan?.running ?? false
  useEffect(() => {
    if (!running) return
    const t = setInterval(() => void refresh(), 1000)
    return () => clearInterval(t)
  }, [running, refresh])

  async function act(what: () => Promise<unknown>) {
    setError('')
    try { await what() } catch (e) { setError((e as Error).message) }
    await refresh()
  }
  const start = (e: FormEvent) => { e.preventDefault(); void act(() => api.startScan(range)) }

  const chosen = range.split(/[\s,]+/).filter(Boolean)
  const toggle = (cidr: string) => setRange((chosen.includes(cidr) ? chosen.filter((c) => c !== cidr) : [...chosen, cidr]).join(', '))

  const known = (h: Host) => lab.devices.find((d) => (h.mac && d.mac === h.mac) || d.ip === h.ip)
  const visible = hosts.filter((h) => h.hidden === showHidden)
  const fresh = visible.filter((h) => !known(h))

  function add(list: Host[]) {
    const onCanvas = lab.devices.filter((d) => !d.parent)
    const top = onCanvas.length ? Math.max(...onCanvas.map((d) => d.y)) + 260 : 0
    const left = onCanvas.length ? Math.min(...onCanvas.map((d) => d.x)) : 0
    const added: Device[] = list.map((h, i) => newDevice(kinds[h.id] ?? h.kind, {
      name: (h.hostname.split('.')[0] || h.ip).slice(0, 100), ip: h.ip, mac: h.mac, services: h.services, check: { method: 'ping', port: null },
      x: left + (i % 5) * 260, y: top + Math.floor(i / 5) * 190,
    }))
    change((l) => { l.devices.push(...added) })
    notify(added.length === 1 ? `${added[0].name} is on the diagram` : `${added.length} devices are on the diagram`)
  }

  return (
    <main className="page">
      <div className="page-head"><h1>Discover</h1></div>
      <form className="scan" onSubmit={start}>
        <label className="field"><span>Address ranges</span>
          <input className="mono" value={range} placeholder="192.168.1.0/24" disabled={running} onChange={(e) => setRange(e.target.value)} />
        </label>
        {running ? <button type="button" onClick={() => void act(api.stopScan)}>Stop scan</button> : <button className="primary">Scan network</button>}
        {networks.length > 1 && (
          <fieldset className="networks" disabled={running}>
            <legend>You are behind {networks.length} routers. Tick the networks to scan:</legend>
            {networks.map((n) => (
              <label key={n.cidr} className="check">
                <input type="checkbox" checked={chosen.includes(n.cidr)} onChange={() => toggle(n.cidr)} />
                <span className="mono">{n.cidr}</span> {n.router && <span className="hint">router {n.router}</span>}
              </label>
            ))}
          </fieldset>
        )}
        <p className="hint">Scan only networks you are allowed to. Up to 1024 addresses at a time. Wake up phones first: a sleeping one may not answer.</p>
      </form>
      {error && <p className="error" role="alert">{error}</p>}
      {scan?.error && <p className="error">{scan.error}</p>}
      {running && scan && (
        <div className="progress"><progress value={scan.done} max={scan.total} /> {scan.done < scan.total ? `${scan.done} of ${scan.total} checked` : 'Looking for silent devices'}, {scan.found} found</div>
      )}
      <div className="list-tools">
        <label className="check"><input type="checkbox" checked={showHidden} onChange={(e) => setShowHidden(e.target.checked)} /> Show hidden</label>
        {fresh.length > 1 && !showHidden && <button onClick={() => add(fresh)}>Add all {fresh.length}</button>}
      </div>
      {visible.length === 0 ? (
        <p className="hint">{showHidden ? 'Nothing is hidden.' : running ? 'Looking for devices…' : 'Nothing found yet. Start a scan to see what is on your network.'}</p>
      ) : (
        <div className="table-wrap">
          <table>
            <thead><tr><th>Address</th><th>Name</th><th>Services</th><th>Type</th><th>Last seen</th><th><span className="sr">Actions</span></th></tr></thead>
            <tbody>
              {visible.map((h) => {
                const device = known(h)
                return (
                  <tr key={h.id}>
                    <td className="mono">{h.ip}{h.mac && <small>{h.mac}</small>}</td>
                    <td>{h.hostname}{h.maker && <small>{h.maker}</small>}</td>
                    <td className="services">{h.services.map((s) => <span key={s.port} title={`Port ${s.port}`}>{s.name}</span>)}</td>
                    <td>{device ? KINDS[device.kind].label : (
                      <select aria-label={`Type of ${h.ip}`} value={kinds[h.id] ?? h.kind} onChange={(e) => setKinds({ ...kinds, [h.id]: e.target.value as Kind })}>
                        {KIND_LIST.map((k) => <option key={k} value={k}>{KINDS[k].label}</option>)}
                      </select>
                    )}</td>
                    <td>{new Date(h.last_seen * 1000).toLocaleString()}</td>
                    <td className="actions">
                      {device ? <button className="text" onClick={() => select({ type: 'device', id: device.id })}>In your lab</button>
                        : <button onClick={() => add([h])}>Add</button>}
                      <button className="text" onClick={() => void act(() => api.hide(h.id, !h.hidden))}>{h.hidden ? 'Unhide' : 'Hide'}</button>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </main>
  )
}
