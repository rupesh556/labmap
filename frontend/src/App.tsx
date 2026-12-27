import { ReactFlowProvider } from '@xyflow/react'
import { ArrowLeftRight, Compass, EthernetPort, LayoutDashboard, LogOut, Map, Moon, Redo2, RefreshCw, Rotate3d, Search, Server, Sun, Table2, Undo2 } from 'lucide-react'
import { lazy, Suspense, useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { api, setLoggedOutHandler } from './api'
import { Diagram, StatusDot } from './Diagram'
import { Discover } from './Discover'
import { Gate as GatePage } from './Gate'
import { KindIcon } from './icons'
import { Inventory } from './Inventory'
import { Overview } from './Overview'
import { Panel } from './Panel'
import { PortsView } from './Ports'
import { Racks } from './Racks'
import { deleteSelected, useStore, type View } from './store'

// three.js is large: only loaded when somebody opens the 3D view
const Flow = lazy(() => import('./Flow'))

type Gate = 'loading' | 'setup' | 'login' | 'in' | 'offline'

export function App() {
  const [gate, setGate] = useState<Gate>('loading')

  const enter = useCallback(async () => {
    try {
      const s = await api.session()
      if (!s.loggedIn) return setGate(s.setup ? 'login' : 'setup')
      // After an expired session the unsaved work is still here: keep it and save it rather than reload over it
      if (useStore.getState().save === 'saved') await useStore.getState().load()
      else useStore.getState().change(() => {})
      setGate('in')
    } catch {
      setGate('offline')
    }
  }, [])

  useEffect(() => {
    setLoggedOutHandler(() => setGate('login'))
    void enter()
  }, [enter])

  if (gate === 'loading') return null
  if (gate === 'offline')
    return (
      <GatePage>
        <div className="gate-card">
          <h2>LabMap can't reach its server</h2>
          <p>Check that the backend is running, then try again.</p>
          <button className="primary" onClick={() => void enter()}>Try again</button>
        </div>
      </GatePage>
    )
  if (gate !== 'in') return <PasswordForm key={gate} setup={gate === 'setup'} onDone={enter} />
  return <Workspace onLogout={() => setGate('login')} />
}

function PasswordForm({ setup, onDone }: { setup: boolean; onDone: () => Promise<void> }) {
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function submit(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      await (setup ? api.setup(password) : api.login(password))
      await onDone()
    } catch (err) {
      setError((err as Error).message)
      setBusy(false)
    }
  }

  return (
    <GatePage>
      <form className="gate-card" onSubmit={submit}>
        <h2>{setup ? 'Set up LabMap' : 'LabMap'}</h2>
        <p>{setup ? 'Choose the password you will log in with. There is no reset by email, so keep it safe.' : 'Enter your password to open your lab.'}</p>
        <label className="field">
          <span>Password</span>
          <input type="password" autoFocus required minLength={setup ? 8 : undefined} value={password}
            autoComplete={setup ? 'new-password' : 'current-password'} onChange={(e) => setPassword(e.target.value)} />
          {setup && <small>At least 8 characters</small>}
        </label>
        {error && <p className="error" role="alert">{error}</p>}
        <button className="primary" disabled={busy}>{setup ? 'Set password' : 'Log in'}</button>
      </form>
    </GatePage>
  )
}

const VIEWS: { id: View; label: string; Icon: typeof Map }[] = [
  { id: 'overview', label: 'Overview', Icon: LayoutDashboard },
  { id: 'diagram', label: 'Diagram', Icon: Map },
  { id: 'flow', label: '3D view', Icon: Rotate3d },
  { id: 'ports', label: 'Ports', Icon: EthernetPort },
  { id: 'racks', label: 'Racks', Icon: Server },
  { id: 'inventory', label: 'Inventory', Icon: Table2 },
  { id: 'discover', label: 'Discover', Icon: Compass },
]

function Workspace({ onLogout }: { onLogout: () => void }) {
  const { view, setView, undo, redo, past, future, toast, save, selected, select, theme, setTheme } = useStore()
  // On a small screen the details cover the page, so they shouldn't follow you to the next one
  const go = (v: View) => { if (matchMedia('(max-width: 860px)').matches) select(null); setView(v) }

  useEffect(() => {
    let stopped = false
    let timer: ReturnType<typeof setTimeout>
    async function poll() {
      try {
        const [statuses, sync, pairs, check] = await Promise.all([api.status(), api.sync(), api.pairs(), api.check()])
        if (!stopped) {
          useStore.setState({ statuses, check })
          useStore.getState().applyPairs(pairs)
          await useStore.getState().applySync(sync)
        }
      } catch { /* the save indicator reports a lost server */ }
      if (!stopped) timer = setTimeout(poll, 5000)
    }
    void poll()
    return () => { stopped = true; clearTimeout(timer) }
  }, [])

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if ((e.target as HTMLElement).closest('input, textarea, select')) return
      const key = e.key.toLowerCase()
      if ((e.ctrlKey || e.metaKey) && key === 'z') { e.preventDefault(); if (e.shiftKey) redo(); else undo() }
      else if ((e.ctrlKey || e.metaKey) && key === 'y') { e.preventDefault(); redo() }
      else if (e.key === 'Delete' || e.key === 'Backspace') deleteSelected()
      else if (e.key === 'Escape') useStore.getState().select(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [undo, redo])

  useEffect(() => {
    if (save === 'saved') return
    const warn = (e: BeforeUnloadEvent) => e.preventDefault()
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [save])

  return (
    <div className="app">
      <header>
        <strong className="brand">LabMap</strong>
        <nav aria-label="Views">
          {VIEWS.map(({ id, label, Icon }) => (
            <button key={id} className="tab" aria-label={label} title={label} aria-current={view === id ? 'page' : undefined} onClick={() => go(id)}>
              <Icon size={16} aria-hidden /> <span>{label}</span>
            </button>
          ))}
        </nav>
        <div className="spacer" />
        <Find />
        <Takeovers />
        <NetworkCheck />
        <Tally />
        <SaveIndicator />
        <button className="icon" title="Undo (Ctrl+Z)" aria-label="Undo" disabled={!past.length} onClick={undo}><Undo2 size={17} /></button>
        <button className="icon" title="Redo (Ctrl+Shift+Z)" aria-label="Redo" disabled={!future.length} onClick={redo}><Redo2 size={17} /></button>
        <button className="icon" title={theme === 'dark' ? 'Light theme' : 'Dark theme'} aria-label={theme === 'dark' ? 'Light theme' : 'Dark theme'}
          onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}>{theme === 'dark' ? <Sun size={17} /> : <Moon size={17} />}</button>
        <button className="icon" title="Log out" aria-label="Log out" disabled={save === 'saving'}
          onClick={async () => { await api.logout().catch(() => {}); onLogout() }}><LogOut size={17} /></button>
      </header>
      <div className="body">
        {view === 'overview' && <Overview />}
        {view === 'diagram' && <ReactFlowProvider><Diagram /></ReactFlowProvider>}
        {view === 'flow' && <Suspense fallback={<main className="page"><p className="hint">Loading the 3D view…</p></main>}><Flow /></Suspense>}
        {view === 'ports' && <PortsView />}
        {view === 'racks' && <Racks />}
        {view === 'inventory' && <Inventory />}
        {view === 'discover' && <Discover />}
        {(view === 'diagram' || (view === 'ports' ? selected?.type === 'link' : view !== 'flow' && view !== 'overview' && selected)) && <Panel />}
      </div>
      {toast && <div className="toast" role="status">{toast}</div>}
    </div>
  )
}

function Find() {
  const lab = useStore((s) => s.lab)
  const [text, setText] = useState('')
  const [open, setOpen] = useState(false)
  const [at, setAt] = useState(0)
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); input.current?.focus(); input.current?.select() }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  const q = text.trim().toLowerCase()
  const hits = q ? lab.devices.filter((d) => [d.name, d.ip, ...d.addresses, d.mac, d.model].some((v) => v.toLowerCase().includes(q))).slice(0, 8) : []
  function pick(id: string) {
    useStore.getState().find(id)
    setText(''); setOpen(false); input.current?.blur()
  }
  return (
    <div className="find" onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false) }}>
      <Search size={15} aria-hidden />
      <input ref={input} type="search" role="combobox" aria-expanded={open && !!q} aria-controls="find-hits" aria-activedescendant={open && hits[at] ? `hit-${hits[at].id}` : undefined}
        aria-label="Find a device" placeholder="Find a device or IP" title="Ctrl+K" value={text} onFocus={() => setOpen(true)}
        onChange={(e) => { setText(e.target.value); setAt(0); setOpen(true) }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && hits[at]) pick(hits[at].id)
          else if (e.key === 'Escape') { setText(''); input.current?.blur() }
          else if (e.key === 'ArrowDown') { e.preventDefault(); setAt(Math.min(at + 1, hits.length - 1)) }
          else if (e.key === 'ArrowUp') { e.preventDefault(); setAt(Math.max(at - 1, 0)) }
        }} />
      {open && q && (
        <div className="hits" id="find-hits" role="listbox" aria-label="Devices found">
          {hits.map((d, i) => (
            <button key={d.id} id={`hit-${d.id}`} role="option" aria-selected={i === at} tabIndex={-1} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(d.id)}>
              <KindIcon kind={d.kind} size={15} /> <span>{d.name}</span> <code>{d.ip}</code> <StatusDot id={d.id} />
            </button>
          ))}
          {!hits.length && <p className="hint">No device matches.</p>}
        </div>
      )}
    </div>
  )
}

/** One look at the real switches and firewalls. In between, everything stays as it was seen. */
function NetworkCheck() {
  const { check, syncs, lab, save, notify } = useStore()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const running = busy || !!check?.running
  const followed = Object.entries(syncs).filter(([, s]) => s.following)
  const failed = followed.filter(([, s]) => s.error)
  async function run(call: () => ReturnType<typeof api.check>) {
    setBusy(true)
    try {
      const done = await call()
      useStore.setState({ check: done })
      const [sync, pairs] = await Promise.all([api.sync(), api.pairs()])
      useStore.getState().applyPairs(pairs)
      await useStore.getState().applySync(sync)
    } catch (e) {
      notify((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const nothing = !followed.length && !lab.pairs.length
  return (
    <div className="check-network" onKeyDown={(e) => { if (e.key === 'Escape') setOpen(false) }}
      onBlur={(e) => { if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setOpen(false) }}>
      <button aria-expanded={open} aria-label="Check network" title="Check network" onClick={() => setOpen(!open)}><RefreshCw size={15} className={running ? 'turning' : ''} aria-hidden /> <span>{running ? 'Checking…' : 'Check network'}</span></button>
      {open && (
        <div className="check-box" role="dialog" aria-label="Check network">
          <p>{check?.at ? <>Last check: <b>{new Date(check.at * 1000).toLocaleString()}</b></> : 'Not checked yet.'}</p>
          {nothing ? <>
            <p className="hint">LabMap doesn’t know your switches yet. Let it find them, with their VLANs and cables.</p>
            <button className="primary" onClick={() => { setOpen(false); useStore.getState().setView('overview') }}>Map my network</button>
          </>
            : <button className="primary" disabled={running || save !== 'saved'} onClick={() => void run(api.checkNow)}>{running ? 'Checking, this takes up to a minute…' : 'Check now'}</button>}
          {check?.at && !running && (
            <div role="status">
              <h3>{check.changes.length ? 'What changed since the check before' : 'Nothing has changed since the check before'}</h3>
              {check.changes.length > 0 && <ul>{check.changes.map((c, i) => <li key={i}>{c}</li>)}</ul>}
            </div>
          )}
          {failed.map(([id, s]) => <p key={id} className="error">{lab.devices.find((d) => d.id === id)?.name}: {s.error}. Shown as it was seen before.</p>)}
          <label className="check"><input type="checkbox" checked={!!check?.auto} disabled={busy} onChange={(e) => void run(() => api.keepChecking(e.target.checked))} /> Keep checking by itself</label>
          <p className="hint">{check?.auto ? 'LabMap reads the switches every minute and watches the firewalls all the time.' : 'Off: the picture stays as it was at the last check, and LabMap won’t notice a firewall takeover until you check again.'}</p>
        </div>
      )}
    </div>
  )
}

/** Stays in view as long as a standby does the work. */
function Takeovers() {
  const { lab, pairs, find } = useStore()
  return lab.pairs.filter((p) => pairs[p.id]?.active === p.standby).map((p) => (
    <button key={p.id} className="takeover" title={pairs[p.id].reason} onClick={() => find(p.standby)}>
      <ArrowLeftRight size={14} aria-hidden /> <span>{lab.devices.find((d) => d.id === p.standby)?.name} has taken over</span>
    </button>
  ))
}

function Tally() {
  const statuses = Object.values(useStore((s) => s.statuses))
  if (!statuses.length) return null
  const up = statuses.filter((s) => s.up).length
  return (
    <span className="tally">
      <i className="dot up" /> {up} online
      {up < statuses.length && <><i className="dot down" /> {statuses.length - up} offline</>}
    </span>
  )
}

function SaveIndicator() {
  const { save, saveError, load, notify } = useStore()
  if (save === 'conflict')
    return (
      <span className="save bad">
        Changed in another window
        <button onClick={() => load().catch((e: Error) => notify(e.message))}>Load latest</button>
      </span>
    )
  if (save === 'error') return <span className="save bad" role="alert">Not saved: {saveError}</span>
  return <span className="save">{save === 'saved' ? 'Saved' : 'Saving…'}</span>
}
