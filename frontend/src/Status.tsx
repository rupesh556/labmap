import { useStore } from './store'

export function StatusDot({ id }: { id: string }) {
  const s = useStore((st) => st.statuses[id])
  if (!s) return null
  const text = s.up ? `Online, ${s.ms} ms` : 'Offline'
  return <i className={`dot ${s.up ? 'up' : 'down'}`} title={text} role="img" aria-label={text} />
}
