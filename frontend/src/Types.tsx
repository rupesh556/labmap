import { Trash2 } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { createPortal } from 'react-dom'
import { KindIcon } from './icons'
import { KIND_LIST, KINDS, removeType, typeRefusal, uid, type Kind } from './model'
import { useStore } from './store'

export interface TypeChoice { kind: Kind; type: string | null }

/** Chooses a device type: a built-in one, one of the user's own, or a new one made on the spot. */
export function TypeSelect({ value, onChange, ...rest }: { value: TypeChoice; onChange: (v: TypeChoice) => void; 'aria-label'?: string }) {
  const types = useStore((s) => s.lab.types)
  const [making, setMaking] = useState(false)
  const own = types.find((t) => t.id === value.type)
  return (
    <>
      <select {...rest} value={own ? `own ${own.id}` : value.kind} onChange={(e) => {
        const v = e.target.value
        if (v === 'new') return setMaking(true)
        const t = types.find((x) => `own ${x.id}` === v)
        onChange(t ? { kind: t.kind, type: t.id } : { kind: v as Kind, type: null })
      }}>
        {types.length > 0 && <optgroup label="Your types">{types.map((t) => <option key={t.id} value={`own ${t.id}`}>{t.name}</option>)}</optgroup>}
        <optgroup label="Built in">{KIND_LIST.map((k) => <option key={k} value={k}>{KINDS[k].label}</option>)}</optgroup>
        <option value="new">Create or remove a type…</option>
      </select>
      {making && <TypeDialog kind={value.kind} onClose={() => setMaking(false)} onMade={(t) => onChange(t)} />}
    </>
  )
}

export function TypeDialog({ kind: like = 'other', onClose, onMade }: { kind?: Kind; onClose: () => void; onMade?: (t: TypeChoice) => void }) {
  const { lab, change } = useStore()
  const [name, setName] = useState('')
  const [kind, setKind] = useState<Kind>(like)
  const [error, setError] = useState('')
  const box = useRef<HTMLDialogElement>(null)
  useEffect(() => { box.current!.showModal() }, [])
  function make(e: FormEvent) {
    e.preventDefault()
    // In the page this can sit inside another form
    e.stopPropagation()
    const no = typeRefusal(lab, name)
    if (no) return setError(no)
    const t = { id: uid(), name: name.trim(), kind }
    change((l) => { l.types.push(t) })
    onMade?.({ kind, type: t.id })
    onClose()
  }
  return createPortal(
    <dialog ref={box} className="types" aria-labelledby="types-title" onClose={onClose} onClick={(e) => { if (e.target === box.current) onClose() }}>
      <form onSubmit={make}>
        <h2 id="types-title">Create a type</h2>
        <label className="field"><span>Name</span>
          <input autoFocus maxLength={40} value={name} placeholder="For example Biometric machine" aria-invalid={!!error} onChange={(e) => { setName(e.target.value); setError('') }} />
          {error && <small className="error" role="alert">{error}</small>}
        </label>
        <label className="field"><span>Looks and works like</span>
          <select value={kind} onChange={(e) => setKind(e.target.value as Kind)}>{KIND_LIST.map((k) => <option key={k} value={k}>{KINDS[k].label}</option>)}</select>
          <small className="hint">Gives it its icon and its ports when you add one.</small>
        </label>
        <div className="types-buttons"><button type="button" onClick={onClose}>Cancel</button><button className="primary">Create type</button></div>
      </form>
      {lab.types.length > 0 && (
        <section>
          <h3>Your types</h3>
          <ul>
            {lab.types.map((t) => {
              const used = lab.devices.filter((d) => d.type === t.id).length
              return (
                <li key={t.id}><KindIcon kind={t.kind} size={16} /> <span>{t.name}</span> <span className="hint">{used} {used === 1 ? 'device' : 'devices'}</span>
                  <button type="button" className="icon danger" aria-label={`Remove type ${t.name}`} title={used ? `Its devices become ${KINDS[t.kind].label}` : 'Remove'} onClick={() => change((l) => removeType(l, t.id))}><Trash2 size={15} /></button>
                </li>
              )
            })}
          </ul>
        </section>
      )}
    </dialog>, document.body)
}
