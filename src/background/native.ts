import type { Status } from '../lib/messages.ts'

/** Patchouli の CLI（Native Messaging のホスト）を通して、アプリと JSON-RPC でやり取りする。 */

const HELLO = {
  name: 'Web クリッパー（Firefox）',
  permissions: ['library', 'assets', 'notes', 'edit', 'window'],
}

/** hello の応答がこれより遅いときは、Patchouli で接続の許可を待っているとみなす。 */
const WAITING_AFTER = 1500

type Port = browser.runtime.Port

interface Pending {
  port: Port
  resolve: (v: unknown) => void
  reject: (e: Error) => void
}

interface RpcMessage {
  id?: number | null
  result?: unknown
  error?: { message?: string }
  method?: string
  params?: unknown
}

/** ホストはあるが、hello を断られた。ほかのホストは試さない。 */
class Refused extends Error {}

let port: Port | undefined
let status: Status = { state: 'offline' }
let opening: Promise<void> | undefined
let next = 1
const pending = new Map<number, Pending>()
const statusListeners = new Set<(s: Status) => void>()
const notifyListeners = new Map<string, (params: unknown) => void>()

export const current = () => status

export function onStatus(fn: (s: Status) => void) {
  statusListeners.add(fn)
}

export function onNotify(method: string, fn: (params: unknown) => void) {
  notifyListeners.set(method, fn)
}

function setStatus(s: Status) {
  status = s
  for (const fn of statusListeners) fn(s)
}

function send(p: Port, method: string, params: unknown): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const id = next++
    pending.set(id, { port: p, resolve, reject })
    try {
      p.postMessage({ jsonrpc: '2.0', id, method, params })
    } catch (e) {
      pending.delete(id)
      reject(e instanceof Error ? e : new Error(String(e)))
    }
  })
}

function receive(msg: RpcMessage) {
  if (typeof msg.id === 'number') {
    const p = pending.get(msg.id)
    if (!p) return
    pending.delete(msg.id)
    if (msg.error) p.reject(new Error(msg.error.message ?? 'Patchouli でエラーが発生しました'))
    else p.resolve(msg.result)
    return
  }
  if (msg.method) notifyListeners.get(msg.method)?.(msg.params)
}

function dropped(p: Port, message: string) {
  for (const [id, x] of pending) {
    if (x.port !== p) continue
    pending.delete(id)
    x.reject(new Error(message))
  }
}

function tryHost(host: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const p = browser.runtime.connectNative(host)
    let settled = false
    const waiting = setTimeout(() => {
      if (!settled) setStatus({ state: 'waiting' })
    }, WAITING_AFTER)
    const settle = () => {
      settled = true
      clearTimeout(waiting)
    }
    p.onMessage.addListener((m: object) => receive(m as RpcMessage))
    p.onDisconnect.addListener(() => {
      const message = p.error?.message ?? 'Patchouli との接続が切れました'
      dropped(p, message)
      if (port === p) {
        port = undefined
        setStatus({ state: 'offline', error: message })
      }
      if (!settled) {
        settle()
        reject(new Error(message))
      }
    })
    send(p, 'hello', HELLO).then(
      () => {
        settle()
        port = p
        setStatus({ state: 'connected' })
        resolve()
      },
      (e: Error) => {
        if (settled) return
        settle()
        p.disconnect()
        reject(new Refused(e.message))
      },
    )
  })
}

/** つながっていなければ、ホストを順に試してつなぐ。 */
export function open(): Promise<void> {
  if (port && status.state === 'connected') return Promise.resolve()
  opening ??= (async () => {
    setStatus({ state: 'connecting' })
    let last = ''
    for (const host of __HOSTS__) {
      try {
        await tryHost(host)
        return
      } catch (e) {
        last = e instanceof Error ? e.message : String(e)
        if (e instanceof Refused) {
          setStatus({ state: 'offline', error: last, unregistered: last.includes('登録されていません') })
          throw e
        }
      }
    }
    setStatus({ state: 'offline', error: last, unregistered: true })
    throw new Error('Patchouli に接続できません')
  })().finally(() => {
    opening = undefined
  })
  return opening
}

export async function call<T = unknown>(method: string, params: object = {}): Promise<T> {
  await open()
  if (!port) throw new Error('Patchouli に接続できません')
  return (await send(port, method, params)) as T
}
