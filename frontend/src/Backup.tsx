import { FileDown, FileUp } from 'lucide-react'
import { useRef, type ChangeEvent } from 'react'
import { findPort, KINDS, normalize, type Lab } from './model'
import { useStore } from './store'

/** Saves the whole lab as a file, and opens such a file again. */
export function Backup() {
  const { lab, change, notify } = useStore()
  const file = useRef<HTMLInputElement>(null)

  function save() {
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([JSON.stringify(lab, null, 2)], { type: 'application/json' }))
    a.download = 'labmap.json'
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 1000)
  }

  async function open(e: ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0]
    e.target.value = ''
    if (!f) return
    try {
      const doc = JSON.parse(await f.text()) as Lab
      if (![doc.networks, doc.devices, doc.links].every(Array.isArray)) throw new Error()
      const ends = doc.links.flatMap((l) => [l.a, l.b])
      if (!doc.devices.every((d) => d.id && d.kind in KINDS && Array.isArray(d.ports) && d.ports.every((p) => Array.isArray(p.tagged)) && Array.isArray(d.services) && d.check)
        || !ends.every((x) => findPort(doc, x))) throw new Error()
      change((l) => { Object.assign(l, normalize(doc)) })
      notify('Backup opened. Undo brings your previous lab back.')
    } catch {
      notify("That file isn't a LabMap backup")
    }
  }

  return (
    <>
      <button onClick={save}><FileDown size={15} aria-hidden /> Save backup</button>
      <button onClick={() => file.current!.click()}><FileUp size={15} aria-hidden /> Open backup</button>
      <input ref={file} type="file" accept=".json,application/json" hidden onChange={(e) => void open(e)} />
    </>
  )
}
