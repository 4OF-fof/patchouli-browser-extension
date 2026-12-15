import type { Place, Places } from './places.ts'

export type ConnState = 'connecting' | 'waiting' | 'connected' | 'offline'

export interface Status {
  state: ConnState
  /** 未接続の理由 */
  error?: string
  /** Native Messaging のホストが見つからない、または Patchouli に拡張機能が登録されていない */
  unregistered?: boolean
}

export interface LibraryInfo {
  name: string | null
  /** 保存先のライブラリを使えない理由 */
  error?: string
}

/** Patchouli で許可されたライブラリ。 */
export interface LibraryChoice {
  id: string
  name: string
}

/** ページから保存するもの。 */
export type SaveItem =
  | { kind: 'image' | 'audio' | 'video'; src: string; alt?: string }
  | { kind: 'url'; url: string; title?: string }

/** ポップアップ・設定・ページから、バックグラウンドへ送るもの。 */
export type Request =
  | { type: 'status' }
  | { type: 'places' }
  | { type: 'library' }
  | { type: 'libraries' }
  | { type: 'clip'; mode: 'url' | 'markdown'; tabId: number; place: Place; tags: string[] }
  | { type: 'save'; item: SaveItem; target?: Place }
  | { type: 'open-app' }
  /** 保存した項目を Voile で開く */
  | { type: 'open-item'; link: string }
  | { type: 'reader'; tabId: number }
  /** purge は、同じ名前の削除済みを完全に削除してから保存する */
  | { type: 'retry'; key: string; purge: boolean }
  | { type: 'move'; ids: string[]; place: Place }
  | { type: 'tag'; id: string; tag: string; on: boolean }

export interface Responses {
  status: Status
  places: Places
  library: LibraryInfo
  libraries: LibraryChoice[]
  clip: null
  save: boolean
  'open-app': null
  'open-item': null
  reader: null
  retry: null
  move: null
  tag: null
}

/** バックグラウンドから、ページへ送るもの。 */
export type TabRequest =
  | { type: 'fetch'; url: string; limit: number }
  | { type: 'extract' }
  | { type: 'reader' }
  | { type: 'toast'; toast: Toast }

export type ToastKind = 'image' | 'audio' | 'video' | 'url' | 'note'

/** 保存の進み具合と結果。同じ key のものは置き換える。 */
export interface Toast {
  key: string
  state: 'saving' | 'saved' | 'failed'
  kind: ToastKind
  name: string
  /** 保存した画像の URL */
  thumb?: string
  /** 保存した素材かノートと、その保存先とタグ */
  id?: string
  place?: Place
  tags?: string[]
  /** 保存したものを Voile で開くリンク */
  link?: string
  /** 一緒に保存した素材。保存先を変えると、一緒に移動する */
  attached?: string[]
  /** 取り込み終えたファイルの件数と、取り込む件数 */
  done?: number
  total?: number
  error?: string
  /** 削除済みに同じ名前があって失敗した */
  trashed?: boolean
}

export type Fetched = { data: string; mime: string } | { tooLarge: true } | { error: string }

export interface Extracted {
  title: string
  /** 画像・動画・音声の位置に imageToken(i) を置いた本文 */
  markdown: string
  media: { kind: MediaKind; src: string; alt: string; html: string }[]
}

export type MediaKind = 'image' | 'video' | 'audio'

export const imageToken = (i: number) => `PATCHOULIIMAGE${i}TOKEN`

/** バックグラウンドから、ポップアップと設定に知らせるもの。 */
export type Broadcast = { type: 'status-changed'; status: Status }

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
