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
    headers: body === undefined ? undefined : { 'Content-Type': body instanceof Blob ? body.type : 'application/json' },
    body: body === undefined || body instanceof Blob ? body : JSON.stringify(body),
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
/** A switch that is read over SNMP: when it last worked, what is wrong, which ports (by ifindex) have a link, and the devices seen on each. */
export interface Sync {
  /** False once LabMap was told to stop: this is then what it saw last. */
  following: boolean
  /** Mbit/s in and out of each port, by ifindex, at the last read. */
  traffic: Record<string, [number, number]>
  read: number | null; error: string; up: Record<string, boolean>; seen: Record<string, Seen> }
export interface Seen { count: number; names: string[]; neighbour: string }
export interface SyncState { rev: number; switches: Record<string, Sync>; conflicts: string[] }
/** A failover pair: who works (null when that can't be told), why, who doesn't answer, and who took over when, newest first. */
export interface PairState { active: string | null; reason: string; down: string[]; answers: boolean | null; history: { device: string; at: number }[] }
/** The last look at the real network, and what was different from the time before. */
export interface CheckState { auto: boolean; running: boolean; at: number | null; changes: string[] }
export interface ScanState { running: boolean; cidr: string; done: number; total: number; found: number; error: string
  /** Looking for the subnets by itself, and still busy with that. */
  whole: boolean; searching: boolean }
/** `sure`: the size comes from a device in it, and is no guess. `scanned`: when the last scan of it began. */
export interface Subnet { cidr: string; gateway: string; name: string; vlan: number | null; how: string; sure: boolean; scanned: number | null }
/** A device on the way from the internet to the ends. Without an id LabMap has no such device. `port` is on the device above it. */
export interface TreeNode { id: string; name: string; kind: Kind; ip: string; mac?: string; port: string | null; own_port: string | null
  mode: 'access' | 'trunk' | null; untagged: number | null; tagged: number[]; more: number; children: TreeNode[] }
/** Mapping the whole network: how far it is, and what came out the last time. */
/** The VLANs of the firewalls against those of the switches. `silent`: firewalls that were read, but told no VLANs. Not `bad`: it may be meant. */
export interface VlanCheck { compared: string[]; silent: string[]; switches: number; found: { text: string; device: string; bad: boolean }[] }
/** One difference between two mappings. `network` is about subnets, VLANs and cables, the others are devices, with their address and type. */
export interface Change { kind: 'new' | 'back' | 'gone' | 'moved' | 'network'; text: string; device: string; ip?: string; type?: Kind }
export interface MapChanges { at: number; since: number; changes: Change[]; more: number }
export interface Survey { running: boolean; step: string; error: string; at: number | null; asked: boolean; gear: number; unread: { ip: string; name: string }[]
  scan: ScanState; subnets: Subnet[]; known: boolean; tree: { roots: TreeNode[]; unplaced: number }; vlans: VlanCheck; history: MapChanges[] }
export interface Host { id: number; ip: string; mac: string; maker: string; hostname: string; services: Service[]; kind: Kind; hidden: boolean; last_seen: number }

export const planUrl = (id: string) => `/api/plans/${id}`
export const api = {
  session: () => call<{ setup: boolean; loggedIn: boolean }>('GET', '/session'),
  setup: (password: string) => call('POST', '/setup', { password }),
  login: (password: string) => call('POST', '/login', { password }),
  logout: () => call('POST', '/logout'),
  getLab: () => call<{ rev: number; doc: Lab }>('GET', '/lab'),
  putLab: (rev: number, doc: Lab) => call<{ rev: number }>('PUT', '/lab', { rev, doc }),
  /** Keeps the map of a floor, a JPEG. */
  addPlan: (image: Blob) => call<{ id: string }>('POST', '/plans', image),
  status: () => call<Record<string, Status>>('GET', '/status'),
  pairs: () => call<Record<string, PairState>>('GET', '/pairs'),
  check: () => call<CheckState>('GET', '/check'),
  checkNow: () => call<CheckState>('POST', '/check'),
  keepChecking: (auto: boolean) => call<CheckState>('PUT', '/check', { auto }),
  sync: () => call<SyncState>('GET', '/sync'),
  connectSwitch: (id: string, community: string) => call<SyncState>('PUT', `/switches/${id}`, { community }),
  readSwitch: (id: string) => call<SyncState>('POST', `/switches/${id}/read`),
  disconnectSwitch: (id: string) => call<SyncState>('DELETE', `/switches/${id}`),
  scan: () => call<ScanState>('GET', '/scan'),
  survey: () => call<Survey>('GET', '/survey'),
  startSurvey: (community: string) => call<Survey>('POST', '/survey', { community }),
  stopSurvey: () => call<Survey>('DELETE', '/survey'),
  startScan: (cidr: string) => call('POST', '/scan', { cidr }),
  stopScan: () => call('DELETE', '/scan'),
  discovered: () => call<Host[]>('GET', '/discovered'),
  hide: (id: number, hidden: boolean) => call('PATCH', `/discovered/${id}`, { hidden }),
}
