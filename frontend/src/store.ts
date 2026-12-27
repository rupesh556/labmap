import { create } from 'zustand'
import { api, ApiError, type CheckState, type PairState, type Status, type Sync, type SyncState } from './api'
import { foldGateways, mainWall, strayGateways } from './lanes'
import { normalize, removeDevice, type Lab, type Port } from './model'

export type Selection = { type: 'device' | 'link'; id: string } | null
export type SaveState = 'saved' | 'saving' | 'error' | 'conflict'
export type View = 'overview' | 'flow' | 'ports' | 'racks' | 'inventory' | 'discover'

interface Store {
  lab: Lab
  rev: number
  past: Lab[]
  future: Lab[]
  save: SaveState
  saveError: string
  statuses: Record<string, Status>
  /** Failover pairs, by id. */
  pairs: Record<string, PairState>
  check: CheckState | null
  /** Devices that follow a real switch, or did: what it said last. */
  syncs: Record<string, Sync>
  /** Cables the switches report where the user has drawn another one. */
  conflicts: string[]
  selected: Selection
  view: View
  /** The network whose ports and cables stand out; the rest fades. */
  lit: string | null
  theme: 'dark' | 'light'
  setTheme: (theme: 'dark' | 'light') => void
  toast: string
  load: () => Promise<void>
  /** Takes in what the server read from the switches, and the lab when that changed it. */
  applySync: (s: SyncState) => Promise<void>
  /** Takes in who works in each failover pair, and says so when that changed. */
  applyPairs: (pairs: Record<string, PairState>) => void
  /** Every change goes through here: one call is one undo step. */
  change: (edit: (lab: Lab) => void) => void
  undo: () => void
  redo: () => void
  select: (s: Selection) => void
  setView: (v: View) => void
  toggleLit: (network: string) => void
  /** Selects a device and shows its details. */
  find: (id: string) => void
  notify: (text: string) => void
}

const HISTORY = 100
let timer: ReturnType<typeof setTimeout> | undefined
let toastTimer: ReturnType<typeof setTimeout> | undefined
let inFlight = false

function saveSoon(ms = 700) {
  clearTimeout(timer)
  timer = setTimeout(flush, ms)
}

async function flush() {
  const { lab, rev, save } = useStore.getState()
  if (inFlight || save === 'conflict') return
  inFlight = true
  try {
    const r = await api.putLab(rev, lab)
    const newer = useStore.getState().lab !== lab
    useStore.setState({ rev: r.rev, saveError: '', save: newer ? 'saving' : 'saved' })
    if (newer) saveSoon()
  } catch (e) {
    const err = e as ApiError
    useStore.setState({ save: err.status === 409 ? 'conflict' : 'error', saveError: err.message })
    // No answer or a server fault: try again. A refused document waits for the next change.
    if (err.status === 0 || err.status >= 500) saveSoon(5000)
    else if (err.status !== 409 && useStore.getState().lab !== lab) saveSoon()
  } finally {
    inFlight = false
  }
}

function keepSelection(lab: Lab, s: Selection): Selection {
  if (!s) return null
  const list: { id: string }[] = s.type === 'device' ? lab.devices : lab.links
  return list.some((x) => x.id === s.id) ? s : null
}

export const useStore = create<Store>((set, get) => {
  const show = (lab: Lab, rest: Partial<Store>) => {
    set({ ...rest, lab, selected: keepSelection(lab, get().selected), ...(get().save === 'conflict' ? {} : { save: 'saving' }) })
    saveSoon()
  }
  return {
    lab: { networks: [], devices: [], links: [], racks: [], pairs: [], types: [], floors: [] },
    rev: 0, past: [], future: [], save: 'saved', saveError: '', statuses: {}, pairs: {}, check: null, syncs: {}, conflicts: [], selected: null, view: 'overview', lit: null, theme: 'dark', toast: '',
    load: async () => {
      const { rev, doc } = await api.getLab()
      clearTimeout(timer)
      set({ rev, lab: normalize(doc), past: [], future: [], save: 'saved', saveError: '', selected: null })
      oneFirewall()
    },
    applyPairs: (pairs) => {
      const { pairs: old, lab, notify } = get()
      set({ pairs })
      const name = (id: string) => lab.devices.find((d) => d.id === id)?.name
      for (const [id, { active }] of Object.entries(pairs)) {
        // An unclear moment in between hides nothing: the history has who worked before
        const before = old[id]?.history[0]?.device
        if (active && before && before !== active && name(active)) notify(`${name(active)} has taken over from ${name(before) ?? 'the other one'}`)
      }
    },
    applySync: async ({ rev, switches, conflicts }) => {
      set({ syncs: switches, conflicts })
      // With unsaved work, wait: the save goes through, and the switches are read again after it
      if (rev <= get().rev || get().save !== 'saved') return
      const newer = await api.getLab()
      if (newer.rev <= get().rev || get().save !== 'saved') return
      const lab = normalize(newer.doc)
      set({ rev: newer.rev, lab, past: [], future: [], selected: keepSelection(lab, get().selected) })
      oneFirewall()
    },
    change: (edit) => {
      const { lab, past } = get()
      const next = structuredClone(lab)
      edit(next)
      show(next, { past: [...past.slice(1 - HISTORY), lab], future: [] })
    },
    undo: () => {
      const { lab, past, future } = get()
      if (past.length) show(past[past.length - 1], { past: past.slice(0, -1), future: [lab, ...future] })
    },
    redo: () => {
      const { lab, past, future } = get()
      if (future.length) show(future[0], { past: [...past, lab], future: future.slice(1) })
    },
    select: (selected) => set({ selected }),
    setView: (view) => set({ view }),
    setTheme: (theme) => {
      document.documentElement.dataset.theme = theme
      try { localStorage.setItem('labmap-theme', theme) } catch { /* private window: it lasts until the page closes */ }
      set({ theme })
    },
    toggleLit: (id) => set({ lit: get().lit === id ? null : id }),
    find: (id) => {
      const { lab, view } = get()
      let top = lab.devices.find((d) => d.id === id)
      while (top?.parent) top = lab.devices.find((d) => d.id === top!.parent)
      const stay = view === 'inventory' || (view === 'ports' && top?.id === id && top.ports.filter((p) => p.type !== 'wifi').length > 1) || (view === 'racks' && !!top?.rack)
      set({ selected: { type: 'device', id }, view: stay ? view : 'inventory', lit: null })
    },
    notify: (toast) => {
      set({ toast })
      clearTimeout(toastTimer)
      toastTimer = setTimeout(() => set({ toast: '' }), 4000)
    },
  }
})

const FOLDED = 'labmap-folded'
/** A firewall has an address in every VLAN. Those that were found as firewalls of their own become addresses of the real one. Once each: after an undo they stay. */
function oneFirewall() {
  const { lab, change, notify } = useStore.getState()
  const main = mainWall(lab)
  let before: string[] = []
  try { before = JSON.parse(localStorage.getItem(FOLDED) ?? '[]') as string[] } catch { /* storage is off */ }
  const stray = main ? strayGateways(lab, main).filter((d) => !before.includes(d.id)) : []
  if (!main || !stray.length) return
  change((l) => foldGateways(l, main, stray))
  try { localStorage.setItem(FOLDED, JSON.stringify([...before, ...stray.map((d) => d.id)].slice(-1000))) } catch { /* storage is off */ }
  notify(`${stray.length} VLAN ${stray.length === 1 ? 'gateway is' : 'gateways are'} now part of ${main.name}, your one firewall. Undo brings ${stray.length === 1 ? 'it' : 'them'} back.`)
}

/** The real switch decides this port's mode, VLANs and speed. */
export const isSynced = (sync: Sync | undefined, p: Port) => !!sync?.following && p.ifindex !== null

export function deleteSelected() {
  const { selected, change } = useStore.getState()
  if (!selected) return
  change((lab) => {
    if (selected.type === 'device') removeDevice(lab, selected.id)
    else lab.links = lab.links.filter((l) => l.id !== selected.id)
  })
}
