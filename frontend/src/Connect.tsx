import { ArrowRight, Plug, Radar, RefreshCw, Square } from 'lucide-react'
import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { api, type Reading, type Survey } from './api'
import { Backup } from './Backup'
import { useStore } from './store'

const STEPS: Record<string, string> = { scan: 'Looking for devices', ask: 'Asking which ones are switches or firewalls', read: 'Reading ports, VLANs and cables' }

/** Where LabMap gets to know the firewall and the switches: one by one by address, or by looking for them. */
export function Connect() {
  const { rev, save, syncs, check, setView, applySync, notify } = useStore()
  const [survey, setSurvey] = useState<Survey | null>(null)
  const [ip, setIp] = useState('')
  const [community, setCommunity] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [done, setDone] = useState<Reading | null>(null)

  const refresh = useCallback(async () => {
    try { setSurvey(await api.survey()); await applySync(await api.sync()) } catch (e) { setError((e as Error).message) }
  }, [applySync])
  useEffect(() => { void refresh() }, [refresh, rev])
  const running = !!survey?.running
  useEffect(() => {
    if (!running) return
    const timer = setInterval(() => void refresh(), 1500)
    return () => clearInterval(timer)
  }, [running, refresh])

  /** One thing at a time, with its error in view. */
  async function act(what: string, call: () => Promise<unknown>) {
    setBusy(what); setError(''); setDone(null)
    try { await call() } catch (e) { setError((e as Error).message) } finally { setBusy(null); await refresh() }
  }
  const connect = (e: FormEvent) => {
    e.preventDefault()
    // The community stays: the next switch mostly has the same one
    void act('connect', async () => { setDone(await api.connect(ip.trim(), community)); setIp('') })
  }
  const rows = survey?.reading ?? []
  const mine = rows.filter((r) => r.id), others = rows.filter((r) => !r.id)
  const idle = busy === null && !running && save === 'saved'

  return (
    <main className="page connect">
      <div><h1>Connect</h1><p className="hint">Enter your firewall and every switch once. LabMap then reads their ports, VLANs, trunks and cables. It only reads, and changes nothing on them.</p></div>

      <form className="card connect-form" onSubmit={connect}>
        <label className="field"><span>IP address of the firewall or switch</span>
          <input className="mono" autoComplete="off" required maxLength={40} placeholder="192.168.1.2" value={ip} onChange={(e) => setIp(e.target.value)} />
        </label>
        <label className="field"><span>SNMP community</span>
          <input type="password" autoComplete="off" required maxLength={100} value={community} onChange={(e) => setCommunity(e.target.value)} />
        </label>
        <button className="primary" disabled={!idle}><Plug size={15} aria-hidden /> {busy === 'connect' ? 'Connecting, up to two minutes…' : 'Connect'}</button>
      </form>
      {error && <p className="connect-result bad" role="alert">{error}</p>}
      {done && <p className={`connect-result ${done.ok ? 'good' : 'bad'}`} role="status">{done.ok ? <><b>{done.name} is connected.</b> {done.text}.</> : <><b>{done.name} answers, but could not be read.</b> {done.text}</>}</p>}

      <section className="card">
        <div className="card-head">
          <h2>Connected{mine.length > 0 && ` (${mine.length})`}</h2>
          {mine.length > 0 && <>
            <button disabled={!idle} onClick={() => void act('all', async () => { useStore.setState({ check: await api.checkNow() }) })}><RefreshCw size={14} className={busy === 'all' ? 'turning' : ''} aria-hidden /> {busy === 'all' ? 'Reading…' : 'Read all again'}</button>
            <button className="primary" onClick={() => setView('map')}>Show the diagram <ArrowRight size={15} aria-hidden /></button>
          </>}
        </div>
        {!survey ? <p className="hint">Loading…</p> : !mine.length ? <p className="hint">Nothing is connected yet. Start with the core switch: it knows the most.</p> : (
          <ul className="reading">
            {mine.map((r) => (
              <li key={r.id}>
                <i className={`dot ${r.ok ? 'up' : 'down'}`} />
                <span><b>{r.name}</b>{r.name !== r.ip && <small>{r.ip}</small>}</span>
                <span className={r.ok ? '' : 'error'}>{r.text}{r.read !== null && <small>Last read {new Date(r.read * 1000).toLocaleString()}{syncs[r.id] && !syncs[r.id].following && ', disconnected since'}</small>}</span>
                {syncs[r.id]?.following && <span className="row">
                  <button disabled={!idle} onClick={() => void act(r.id, () => api.readSwitch(r.id))}>{busy === r.id ? 'Reading…' : 'Read again'}</button>
                  <button disabled={!idle} onClick={() => void act('off', async () => { await api.disconnectSwitch(r.id); notify('Disconnected. What was read stays in the diagram.') })}>Disconnect</button>
                </span>}
              </li>
            ))}
          </ul>
        )}
        {mine.length > 0 && <label className="check"><input type="checkbox" checked={!!check?.auto} disabled={!idle} onChange={(e) => { const on = e.target.checked; void act('auto', async () => { useStore.setState({ check: await api.keepChecking(on) }) }) }} /> Read them again every minute by itself</label>}
      </section>

      <section className="card">
        <h2>Find the others by itself</h2>
        {running && survey ? (
          <div className="connect-search" role="status">
            <Radar size={20} className="turning" aria-hidden />
            <span><b>{STEPS[survey.step] ?? 'Starting'}</b><small>{survey.step !== 'scan' ? 'This can take a few minutes.' : survey.scan.searching ? 'Finding out which subnets there are…' : `${survey.scan.done} of ${survey.scan.total} addresses, ${survey.scan.found} devices found`}</small></span>
            <button onClick={() => void act('stop', api.stopSurvey)}><Square size={13} aria-hidden /> Stop</button>
          </div>
        ) : <>
          <p className="hint">{survey?.known ? 'LabMap looks through your subnets for more switches and firewalls that have the same community.' : 'Connect one switch or firewall first. LabMap can then look for more that have the same community.'}</p>
          <div className="row"><button disabled={!idle || !survey?.known} onClick={() => void act('search', () => api.startSurvey(''))}><Radar size={15} aria-hidden /> Search my network</button></div>
          {survey?.error && <p className="error" role="alert">{survey.error}</p>}
        </>}
        {!running && others.length > 0 && (
          <details>
            <summary>Found, but not read ({others.length})</summary>
            <ul className="reading">{others.map((r) => <li key={r.ip}><i className="dot down" /><span><b>{r.name || r.ip}</b>{r.name && r.name !== r.ip && <small>{r.ip}</small>}</span><span>{r.text}</span><button onClick={() => { setIp(r.ip); window.scrollTo({ top: 0 }) }}>Use this address</button></li>)}</ul>
          </details>
        )}
      </section>

      <details className="card">
        <summary><b>It doesn’t connect?</b></summary>
        <ol>
          <li>On the switch or firewall, turn on SNMP v2c with a read-only community.</li>
          <li>On a firewall, also allow SNMP on the interface this server is connected to. Never on the internet side.</li>
          <li>If the device has a list of who may ask, add the IP address of this server.</li>
          <li>Turn on LLDP on the switches: then they tell exactly which port goes to which.</li>
        </ol>
      </details>
      <section className="card"><h2>Backup</h2><div className="row"><Backup /></div></section>
    </main>
  )
}
