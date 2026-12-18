import type { Stage, Status } from '../lib/messages.ts'
import { Failed, isReason } from '../lib/reasons.ts'

/** Patchouli の CLI（Native Messaging のホスト）を通して、コアと JSON-RPC でやり取りする。 */

const PERMISSIONS = ['item.read', 'item.write', 'asset.create', 'note.create']

/** ページの Cookie を渡してコアにファイルを取得させる権限。hello では求められないので、「Cookie を送信」をオンにするときに permit で求める */
export const COOKIE_PERMISSION = 'cookie.send'

/** 一覧には許されたライブラリしか出ないので、まだ決めていないライブラリはすべて許可を求める。 */
const HELLO = {
  name: `Web クリッパー（${__BROWSER__ === 'chrome' ? 'Chrome' : 'Firefox'}）`,
  protocol: '1.0',
  permissions: PERMISSIONS,
  libraries: '*',
}

/** コアの JSON-RPC のエラーコード。FAILED は CLI がコアを起動できない・つなげないときにも返す */
const FAILED = -32000
const PROTOCOL = -32002

const EVENTS = ['libraries.changed']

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
  method?: string
  params?: { event?: string; library?: string | null; data?: unknown }
  result?: unknown
  error?: { code?: number; message?: string; data?: { reason?: unknown; status?: unknown; retryAfter?: unknown } }
}

/** コアが返した、理由のない失敗。 */
class RpcFailure extends Error {
  constructor(
    message: string,
    readonly code: number | undefined,
  ) {
    super(message)
  }
}

/** ホストはあるが、hello を断られた。ほかのホストは試さない。 */
class Refused extends Error {
  constructor(
    message: string,
    readonly stage: Stage,
  ) {
    super(message)
  }
}

/** hello を断られたときに止まった段。口の版が合わなければ Patchouli の更新が要る。 */
function stageOf(e: Error): Stage {
  const code = e instanceof RpcFailure ? e.code : undefined
  if (code === FAILED) return 'start'
  if (code === PROTOCOL) return 'install'
  return 'allow'
}

let port: Port | undefined
let status: Status = { state: 'offline' }
let opening: Promise<void> | undefined
let next = 1
const pending = new Map<number, Pending>()
const statusListeners = new Set<(s: Status) => void>()
const eventListeners = new Set<(event: string) => void>()

export const current = () => status

export function onStatus(fn: (s: Status) => void) {
  statusListeners.add(fn)
}

/** コアからの知らせ。EVENTS に書いたものだけが届く。 */
export function onEvent(fn: (event: string) => void) {
  eventListeners.add(fn)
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
  if (msg.method === 'event') {
    const event = msg.params?.event
    if (event) for (const fn of eventListeners) fn(event)
    return
  }
  if (typeof msg.id !== 'number') return
  const p = pending.get(msg.id)
  if (!p) return
  pending.delete(msg.id)
  if (msg.error) p.reject(errorOf(msg.error))
  else p.resolve(msg.result)
}

/** コアの失敗。error.data に理由があれば Failed にする。 */
function errorOf(error: NonNullable<RpcMessage['error']>): Error {
  const message = error.message ?? 'Patchouli でエラーが発生しました'
  const d = error.data
  if (!d || !isReason(d.reason)) return new RpcFailure(message, error.code)
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
  const status = num(d.status)
  const retryAfter = num(d.retryAfter)
  return new Failed(
    { reason: d.reason, ...(status !== undefined && { status }), ...(retryAfter !== undefined && { retryAfter }) },
    'core',
    message,
  )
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
      // Firefox は port.error に、Chrome は runtime.lastError に理由を入れる
      const message = p.error?.message ?? browser.runtime.lastError?.message ?? 'Patchouli との接続が切れました'
      dropped(p, message)
      if (port === p) {
        port = undefined
        setStatus({ state: 'offline', error: message, stage: 'start' })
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
        send(p, 'subscribe', { events: EVENTS }).catch(() => {})
        setStatus({ state: 'connected' })
        resolve()
      },
      (e: Error) => {
        if (settled) return
        settle()
        p.disconnect()
        reject(new Refused(e.message, stageOf(e)))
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
          setStatus({ state: 'offline', error: last, stage: e.stage })
          throw e
        }
      }
    }
    setStatus({ state: 'offline', error: last, stage: 'install' })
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

/** コアの窓で権限の追加を求める。許されたら true。一度許した権限は、つなぎ直しても残る。 */
export async function permit(permission: string): Promise<boolean> {
  const r = await call<{ permissions: string[] }>('permissions.request', { permissions: [permission] })
  return r.permissions.includes(permission)
}

/** コアの窓を開く。接続を断られていても許可を変えられるよう、つながっていなければ名乗らずに送る。 */
export async function showWindow(params: object = {}): Promise<void> {
  if (port && status.state === 'connected') {
    await send(port, 'window.show', params)
    return
  }
  let last: unknown = new Error('Patchouli に接続できません')
  for (const host of __HOSTS__) {
    const p = browser.runtime.connectNative(host)
    try {
      await new Promise<void>((resolve, reject) => {
        p.onMessage.addListener((m: object) => receive(m as RpcMessage))
        p.onDisconnect.addListener(() => {
          const message = p.error?.message ?? browser.runtime.lastError?.message ?? 'Patchouli との接続が切れました'
          dropped(p, message)
          reject(new Error(message))
        })
        send(p, 'window.show', params).then(() => resolve(), reject)
      })
      p.disconnect()
      return
    } catch (e) {
      last = e
      p.disconnect()
    }
  }
  throw last
}

/** コアの Popup で知らせる。つながっていなければ出せないので、失敗は捨てる。 */
export function notice(level: 'info' | 'error', text: string): Promise<void> {
  return call('notice.show', { level, text }).then(
    () => {},
    () => {},
  )
}
