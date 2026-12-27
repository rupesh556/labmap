import { create } from 'zustand'
import { api, ApiError, type Status } from './api'
import { removeDevice, type Lab } from './model'

export type Selection = { type: 'device' | 'link'; id: string } | null
export type SaveState = 'saved' | 'saving' | 'error' | 'conflict'
export type View = 'diagram' | 'inventory' | 'discover'

interface Store {
  lab: Lab
  rev: number
  past: Lab[]
  future: Lab[]
  save: SaveState
  saveError: string
  statuses: Record<string, Status>
  selected: Selection
  view: View
  toast: string
  load: () => Promise<void>
  /** Every change goes through here: one call is one undo step. */
  change: (edit: (lab: Lab) => void) => void
  undo: () => void
  redo: () => void
  select: (s: Selection) => void
  setView: (v: View) => void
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
    lab: { networks: [], devices: [], links: [] },
    rev: 0, past: [], future: [], save: 'saved', saveError: '', statuses: {}, selected: null, view: 'diagram', toast: '',
    load: async () => {
      const { rev, doc } = await api.getLab()
      clearTimeout(timer)
      set({ rev, lab: doc, past: [], future: [], save: 'saved', saveError: '', selected: null })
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
    notify: (toast) => {
      set({ toast })
      clearTimeout(toastTimer)
      toastTimer = setTimeout(() => set({ toast: '' }), 4000)
    },
  }
})

export function deleteSelected() {
  const { selected, change } = useStore.getState()
  if (!selected) return
  change((lab) => {
    if (selected.type === 'device') removeDevice(lab, selected.id)
    else lab.links = lab.links.filter((l) => l.id !== selected.id)
  })
}
