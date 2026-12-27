import { FileDown, FileUp } from 'lucide-react'
import { useRef, type ChangeEvent } from 'react'
import { api, planUrl } from './api'
import { findPort, KINDS, normalize, type Lab } from './model'
import { useStore } from './store'

const dataUrl = (b: Blob) => new Promise<string>((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result as string); r.onerror = () => no(r.error); r.readAsDataURL(b) })

/** Saves the whole lab as a file, and opens such a file again. */
export function Backup() {
  const { lab, change, notify } = useStore()
  const file = useRef<HTMLInputElement>(null)

  async function save() {
    // With the maps of the floors, so that the file is complete
    const plans: Record<string, string> = {}
    for (const f of lab.floors) if (f.plan) {
      const r = await fetch(planUrl(f.plan)).catch(() => null)
      if (r?.ok) plans[f.plan] = await dataUrl(await r.blob())
      else notify(`The map of ${f.name} couldn't be read, so it isn't in the backup`)
    }
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([JSON.stringify({ ...lab, plans }, null, 2)], { type: 'application/json' }))
    a.download = 'labmap.json'
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 1000)
  }

  async function open(e: ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0]
    e.target.value = ''
    if (!f) return
    try {
      const doc = JSON.parse(await f.text()) as Lab & { plans?: Record<string, string> }
      if (![doc.networks, doc.devices, doc.links].every(Array.isArray)) throw new Error()
      const ends = doc.links.flatMap((l) => [l.a, l.b])
      if (!doc.devices.every((d) => d.id && d.kind in KINDS && Array.isArray(d.ports) && d.ports.every((p) => Array.isArray(p.tagged)) && Array.isArray(d.services) && d.check)
        || !ends.every((x) => findPort(doc, x))) throw new Error()
      const next = normalize(doc)
      for (const f of next.floors) if (f.plan) {
        const image = doc.plans?.[f.plan]
        // Without it, the floor is shown as an empty one
        f.plan = image?.startsWith('data:image/jpeg;base64,') ? (await api.addPlan(await (await fetch(image)).blob())).id : null
      }
      change((l) => { Object.assign(l, next) })
      notify('Backup opened. Undo brings your previous lab back.')
    } catch {
      notify("That file isn't a LabMap backup")
    }
  }

  return (
    <>
      <button onClick={() => void save()}><FileDown size={15} aria-hidden /> Save backup</button>
      <button onClick={() => file.current!.click()}><FileUp size={15} aria-hidden /> Open backup</button>
      <input ref={file} type="file" accept=".json,application/json" hidden onChange={(e) => void open(e)} />
    </>
  )
}
