import type { Chunk, Head } from './fetch.ts'
import type { Library, Place, Places } from './places.ts'
import type { FailureInfo } from './reasons.ts'

export type ConnState = 'connecting' | 'waiting' | 'connected' | 'offline'

export interface Status {
  state: ConnState
  /** 未接続の理由 */
  error?: string
  /** Native Messaging のホストが見つからない、または Patchouli に拡張機能が登録されていない */
  unregistered?: boolean
}

/** ページから保存するもの。 */
export type SaveItem =
  | { kind: 'image' | 'audio' | 'video'; src: string; alt?: string }
  | { kind: 'url'; url: string; title?: string }

/** ポップアップ・設定・ページから、バックグラウンドへ送るもの。 */
export type Request =
  | { type: 'status' }
  | { type: 'libraries' }
  | { type: 'places'; library: string }
  | { type: 'clip'; mode: 'url' | 'markdown'; tabId: number; place: Place; tags: string[] }
  | { type: 'save'; item: SaveItem; target?: Place }
  | { type: 'open-app' }
  /** コアのウィンドウで、ライブラリの許可を変更する */
  | { type: 'allow-libraries' }
  | { type: 'reader'; tabId: number }

export interface Responses {
  status: Status
  libraries: Library[]
  places: Places
  clip: null
  save: boolean
  'open-app': null
  'allow-libraries': null
  reader: null
}

/** バックグラウンドから、ページへ送るもの。fetch・read・cancel はページの中での取得で、id ごとに本文を CHUNK ずつ渡す。 */
export type TabRequest =
  | { type: 'fetch'; id: string; url: string; accept?: string }
  | { type: 'read'; id: string }
  | { type: 'cancel'; id: string }
  /** 右クリックした要素が src を表示していれば、保存するファイルの URL */
  | { type: 'source'; src: string }
  | { type: 'extract' }
  | { type: 'reader' }

export interface TabResponses {
  fetch: { head: Head } | { failed: FailureInfo }
  read: Chunk | { done: true } | { failed: FailureInfo }
  cancel: null
  source: string | null
  extract: Extracted
  reader: null
}

export interface Extracted {
  title: string
  /** 画像・動画・音声の位置に imageToken(i) を置いた本文 */
  markdown: string
  media: { kind: MediaKind; src: string; alt: string; html: string }[]
}

export type MediaKind = 'image' | 'video' | 'audio'

export const imageToken = (i: number) => `PATCHOULIIMAGE${i}TOKEN`

/** バックグラウンドから、ポップアップと設定に知らせるもの。 */
export type Broadcast = { type: 'status-changed'; status: Status } | { type: 'libraries-changed' }

export const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e))

/** answer の返事。Chrome は返事を JSON にして送り、リスナーが返した Promise の失敗も Error も届かないので、失敗は文字列で返す。 */
type Reply = { value?: unknown } | { error: string }

/** 届いたメッセージに handle の結果で答える。Chrome はリスナーが返した Promise を待たないので、sendResponse で返す。 */
export function answer(
  handle: (msg: unknown, sender: browser.runtime.MessageSender) => Promise<unknown> | undefined,
) {
  browser.runtime.onMessage.addListener((msg: unknown, sender, respond) => {
    const p = handle(msg, sender)
    if (!p) return
    p.then(
      (value) => respond({ value } satisfies Reply),
      (e: unknown) => respond({ error: errorText(e) } satisfies Reply),
    )
    return true
  })
}

/** answer が返した返事から結果を取り出す。失敗の返事なら例外にする。 */
export function received<T>(reply: unknown): T {
  const r = reply as Reply | undefined
  if (!r) throw new Error('応答がありません')
  if ('error' in r) throw new Error(r.error)
  return r.value as T
}

export async function ask<R extends Request>(req: R): Promise<Responses[R['type']]> {
  return received(await browser.runtime.sendMessage(req))
}
