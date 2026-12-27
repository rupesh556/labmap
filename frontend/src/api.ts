import type { Kind, Lab, Service } from './model'

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message)
  }
}

let onLoggedOut = () => {}
export const setLoggedOutHandler = (f: () => void) => { onLoggedOut = f }

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const r = await fetch(`/api${path}`, {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  }).catch(() => { throw new ApiError(0, "Can't reach the server") })
  const data = await r.json().catch(() => null)
  if (!r.ok) {
    if (r.status === 401 && path !== '/login') onLoggedOut()
    const detail = data?.detail
    const text = Array.isArray(detail) ? detail[0]?.msg?.replace(/^Value error, /, '') : detail
    throw new ApiError(r.status, text || `The server answered with an error (${r.status})`)
  }
  return data as T
}

export interface Status { up: boolean; ms: number | null; checked: number; since: number }
export interface ScanState { running: boolean; cidr: string; done: number; total: number; found: number; error: string }
export interface FoundNetwork { cidr: string; router: string }
export interface Host { id: number; ip: string; mac: string; maker: string; hostname: string; services: Service[]; kind: Kind; hidden: boolean; last_seen: number }

export const api = {
  session: () => call<{ setup: boolean; loggedIn: boolean }>('GET', '/session'),
  setup: (password: string) => call('POST', '/setup', { password }),
  login: (password: string) => call('POST', '/login', { password }),
  logout: () => call('POST', '/logout'),
  getLab: () => call<{ rev: number; doc: Lab }>('GET', '/lab'),
  putLab: (rev: number, doc: Lab) => call<{ rev: number }>('PUT', '/lab', { rev, doc }),
  status: () => call<Record<string, Status>>('GET', '/status'),
  scan: () => call<ScanState>('GET', '/scan'),
  networks: () => call<FoundNetwork[]>('GET', '/networks'),
  startScan: (cidr: string) => call('POST', '/scan', { cidr }),
  stopScan: () => call('DELETE', '/scan'),
  discovered: () => call<Host[]>('GET', '/discovered'),
  hide: (id: number, hidden: boolean) => call('PATCH', `/discovered/${id}`, { hidden }),
}
