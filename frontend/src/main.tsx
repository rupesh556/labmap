import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import '@xyflow/react/dist/style.css'
import { useStore } from './store'
import './style.css'

let saved: string | null = null
try { saved = localStorage.getItem('labmap-theme') } catch { /* storage is off */ }
if (saved === 'light') useStore.getState().setTheme('light')

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>)
