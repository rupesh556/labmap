import { ReactFlowProvider } from '@xyflow/react'
import { Compass, EthernetPort, LogOut, Map, Redo2, Server, Table2, Undo2 } from 'lucide-react'
import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { api, setLoggedOutHandler } from './api'
import { Diagram } from './Diagram'
import { Discover } from './Discover'
import { Inventory } from './Inventory'
import { Panel } from './Panel'
import { PortsView } from './Ports'
import { Racks } from './Racks'
import { deleteSelected, useStore, type View } from './store'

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
      <main className="gate">
        <div className="gate-card">
          <h1>LabMap can't reach its server</h1>
          <p>Check that the backend is running, then try again.</p>
          <button className="primary" onClick={() => void enter()}>Try again</button>
        </div>
      </main>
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
    <main className="gate">
      <form className="gate-card" onSubmit={submit}>
        <h1>{setup ? 'Set up LabMap' : 'LabMap'}</h1>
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
    </main>
  )
}

const VIEWS: { id: View; label: string; Icon: typeof Map }[] = [
  { id: 'diagram', label: 'Diagram', Icon: Map },
  { id: 'ports', label: 'Ports', Icon: EthernetPort },
  { id: 'racks', label: 'Racks', Icon: Server },
  { id: 'inventory', label: 'Inventory', Icon: Table2 },
  { id: 'discover', label: 'Discover', Icon: Compass },
]

function Workspace({ onLogout }: { onLogout: () => void }) {
  const { view, setView, undo, redo, past, future, toast, save } = useStore()

  useEffect(() => {
    let stopped = false
    let timer: ReturnType<typeof setTimeout>
    async function poll() {
      try {
        const [statuses, sync] = await Promise.all([api.status(), api.sync()])
        if (!stopped) {
          useStore.setState({ statuses })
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
            <button key={id} className="tab" aria-current={view === id ? 'page' : undefined} onClick={() => setView(id)}>
              <Icon size={16} aria-hidden /> <span>{label}</span>
            </button>
          ))}
        </nav>
        <div className="spacer" />
        <Tally />
        <SaveIndicator />
        <button className="icon" title="Undo (Ctrl+Z)" aria-label="Undo" disabled={!past.length} onClick={undo}><Undo2 size={17} /></button>
        <button className="icon" title="Redo (Ctrl+Shift+Z)" aria-label="Redo" disabled={!future.length} onClick={redo}><Redo2 size={17} /></button>
        <button className="icon" title="Log out" aria-label="Log out" disabled={save === 'saving'}
          onClick={async () => { await api.logout().catch(() => {}); onLogout() }}><LogOut size={17} /></button>
      </header>
      <div className="body">
        {view === 'diagram' && <ReactFlowProvider><Diagram /></ReactFlowProvider>}
        {view === 'ports' && <PortsView />}
        {view === 'racks' && <Racks />}
        {view === 'inventory' && <Inventory />}
        {view === 'discover' && <Discover />}
        <Panel />
      </div>
      {toast && <div className="toast" role="status">{toast}</div>}
    </div>
  )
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
