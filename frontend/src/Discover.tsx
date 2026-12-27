import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { api, type Host, type ScanState } from './api'
import { newDevice, type Device } from './model'
import { useStore } from './store'
import { TypeSelect, type TypeChoice } from './Types'

export function Discover() {
  const { lab, change, notify, select } = useStore()
  const [scan, setScan] = useState<ScanState | null>(null)
  const [hosts, setHosts] = useState<Host[]>([])
  const [range, setRange] = useState('')
  const [kinds, setKinds] = useState<Record<number, TypeChoice>>({})
  const [showHidden, setShowHidden] = useState(false)
  const [error, setError] = useState('')

  const refresh = useCallback(async () => {
    try {
      const [s, h] = await Promise.all([api.scan(), api.discovered()])
      setScan(s)
      setHosts(h)
      setRange((r) => r || (s.whole ? '' : s.cidr))
    } catch (e) {
      setError((e as Error).message)
    }
  }, [])
  useEffect(() => { void refresh() }, [refresh])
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

  const known = (h: Host) => lab.devices.find((d) => (h.mac && d.mac === h.mac) || d.ip === h.ip || d.addresses.includes(h.ip))
  const visible = hosts.filter((h) => h.hidden === showHidden)
  const fresh = visible.filter((h) => !known(h))

  function add(list: Host[]) {
    const onCanvas = lab.devices.filter((d) => !d.parent)
    const top = onCanvas.length ? Math.max(...onCanvas.map((d) => d.y)) + 260 : 0
    const left = onCanvas.length ? Math.min(...onCanvas.map((d) => d.x)) : 0
    const added: Device[] = list.map((h, i) => newDevice(kinds[h.id]?.kind ?? h.kind, {
      type: lab.types.some((t) => t.id === kinds[h.id]?.type) ? kinds[h.id].type : null,
      name: (h.hostname.split('.')[0] || h.ip).slice(0, 100), ip: h.ip, mac: h.mac, services: h.services, check: { method: 'ping', port: null },
      x: left + (i % 5) * 260, y: top + Math.floor(i / 5) * 190,
    }))
    change((l) => { l.devices.push(...added) })
    notify(added.length === 1 ? `${added[0].name} is in the inventory` : `${added.length} devices are in the inventory`)
  }

  return (
    <main className="page">
      <div className="page-head"><h1>Discover</h1></div>
      <form className="scan" onSubmit={start}>
        <label className="field"><span>Address ranges</span>
          <input className="mono" value={range} placeholder="Empty: find all subnets" disabled={running} onChange={(e) => setRange(e.target.value)} />
        </label>
        {running ? <button type="button" onClick={() => void act(api.stopScan)}>Stop scan</button> : <button className="primary">Scan network</button>}
        <p className="hint">Scan only networks you are allowed to. Leave the field empty and LabMap finds the subnets itself, or enter ranges such as 192.168.1.0/24. Wake up phones first: a sleeping one may not answer.</p>
      </form>
      {error && <p className="error" role="alert">{error}</p>}
      {scan?.error && <p className="error">{scan.error}</p>}
      {running && scan && (
        <div className="progress"><progress value={scan.done} max={scan.total} /> {scan.searching ? 'Finding out which subnets there are' : scan.done < scan.total ? `${scan.done} of ${scan.total} checked` : 'Looking for silent devices'}, {scan.found} found</div>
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
                    <td>{device?.addresses.includes(h.ip) ? <>Gateway<small>of {device.name}</small></> : <TypeSelect aria-label={`Type of ${h.ip}`} value={device ?? kinds[h.id] ?? { kind: h.kind, type: null }}
                      onChange={(v) => (device ? change((l) => { Object.assign(l.devices.find((d) => d.id === device.id)!, { kind: v.kind, type: v.type }) }) : setKinds((k) => ({ ...k, [h.id]: v })))} />}</td>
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
