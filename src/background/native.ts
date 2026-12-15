import type { Status } from '../lib/messages.ts'
import { load as loadSettings } from '../lib/settings.ts'

/** Patchouli の CLI（Native Messaging のホスト）を通して、コアと JSON-RPC でやり取りする。 */

const HELLO = {
  name: `Web クリッパー（${__BROWSER__ === 'chrome' ? 'Chrome' : 'Firefox'}）`,
  protocol: '1.0',
  permissions: ['item.read', 'item.write', 'asset.create', 'note.create'],
}

/** 保存先のライブラリを選んでいなくても使える操作。 */
const WITHOUT_LIBRARY = new Set(['libraries.list', 'window.show'])

/** 確かめが要る失敗の番号。 */
const CONFIRM = -32003

export const CHOOSE_LIBRARY = 'Web クリッパーの設定で、保存先のライブラリを選んでください'

/** hello の応答がこれより遅いときは、Patchouli で接続の許可を待っているとみなす。 */
const WAITING_AFTER = 1500

type Port = browser.runtime.Port

interface Pending {
  port: Port
  resolve: (v: unknown) => void
  reject: (e: Error) => void
}

interface RpcError {
  code?: number
  message?: string
  data?: { kind?: string } | null
}

interface RpcMessage {
  id?: number | null
  result?: unknown
  error?: RpcError
}

/** ホストはあるが、hello を断られた。ほかのホストは試さない。 */
class Refused extends Error {}

/** 削除済みに同じ名前がある。利用者に確かめてから purgeTrashed を付けて送り直す。 */
export class Trashed extends Error {}

function failure(e: RpcError): Error {
  const message = e.message ?? 'Patchouli でエラーが発生しました'
  return e.code === CONFIRM && e.data?.kind === 'trashed' ? new Trashed(message) : new Error(message)
}

let port: Port | undefined
/** いまの接続の hello で指定したライブラリ。 */
let library = ''
/** Voile のリンクのスキーム。開発版のコアにつないでいれば、開発版の Voile のもの。 */
let scheme = 'voile'
let status: Status = { state: 'offline' }
let opening: Promise<void> | undefined
let next = 1
const pending = new Map<number, Pending>()
const statusListeners = new Set<(s: Status) => void>()

export const current = () => status

/** いまのライブラリの項目を Voile で開くリンク。 */
export const itemLink = (id: string) => `${scheme}://open?${new URLSearchParams({ library, item: id })}`

export function onStatus(fn: (s: Status) => void) {
  statusListeners.add(fn)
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
  if (typeof msg.id !== 'number') return
  const p = pending.get(msg.id)
  if (!p) return
  pending.delete(msg.id)
  if (msg.error) p.reject(failure(msg.error))
  else p.resolve(msg.result)
}

function dropped(p: Port, message: string) {
  for (const [id, x] of pending) {
    if (x.port !== p) continue
    pending.delete(id)
    x.reject(new Error(message))
  }
}

function tryHost(host: string, lib: string): Promise<void> {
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
        setStatus({ state: 'offline', error: message })
      }
      if (!settled) {
        settle()
        reject(new Error(message))
      }
    })
    // 一覧には許されたライブラリしか出ないので、保存先を選ぶまではすべてを求める
    send(p, 'hello', { ...HELLO, ...(lib ? { library: lib } : { libraries: '*' }) }).then(
      () => {
        settle()
        port = p
        library = lib
        scheme = host.endsWith('.debug') ? 'voile-debug' : 'voile'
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
    const lib = (await loadSettings()).library
    let last = ''
    for (const host of __HOSTS__) {
      try {
        await tryHost(host, lib)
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
  if (!library && !WITHOUT_LIBRARY.has(method)) throw new Error(CHOOSE_LIBRARY)
  return (await send(port, method, params)) as T
}

/** 保存先のライブラリを変えたとき。新しいライブラリを指定してつなぎ直す。 */
export function reconnect() {
  const p = port
  if (!p) return
  port = undefined
  dropped(p, '保存先のライブラリを変更したため、接続し直しました')
  p.disconnect()
  open().catch(() => {})
}
