import type { Chunk, Head } from './fetch.ts'
import type { Folder, Library, Place, Places } from './places.ts'
import type { FailureInfo } from './reasons.ts'
import type { Duplicate } from './settings.ts'

export type ConnState = 'connecting' | 'waiting' | 'connected' | 'offline'

/** 未接続のときに止まった段。install は Patchouli のインストール（ホストが見つからない・版が合わない）、start はコアの起動と接続、allow はこの拡張機能の許可 */
export type Stage = 'install' | 'start' | 'allow'

export interface Status {
  state: ConnState
  /** 未接続の理由 */
  error?: string
  stage?: Stage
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
  /** place が null なら、URL とノートそれぞれの既定の保存先に入れる */
  | { type: 'clip'; mode: 'url' | 'markdown'; tabId: number; place: Place | null; tags: string[] }
  | { type: 'save'; item: SaveItem; target?: Place }
  | { type: 'open-app' }
  /** コアのウィンドウで、ライブラリの許可を変更する */
  | { type: 'allow-libraries' }
  | { type: 'reader'; tabId: number }
  /** ページで範囲を囲んで撮影する */
  | { type: 'shot'; tabId: number }
  /** ページの画像をまとめて保存する画面を重ねる */
  | { type: 'bulk'; tabId: number }
  /** コアに Cookie を渡す権限を求める。許されたら true */
  | { type: 'cookie-permission' }
  /** 撮影の範囲を選び終えた。rect は表示範囲の中の CSS ピクセルで、null なら表示範囲の全体 */
  | { type: 'capture'; rect: Rect | null; dpr: number }
  /** 保存時のウィンドウ（id）で取得したファイルと同じ内容の項目が、library にあるか */
  | { type: 'duplicates'; id: string; library: string }
  | { type: 'create-folder'; library: string; name: string }
  /** 最近使った保存先（新しい順） */
  | { type: 'recent' }

export interface Responses {
  status: Status
  libraries: Library[]
  places: Places
  clip: null
  save: boolean
  'open-app': null
  'allow-libraries': null
  reader: null
  shot: null
  bulk: null
  'cookie-permission': boolean
  capture: null
  /** where は既存の項目の保存先の名前 */
  duplicates: { where: string } | null
  'create-folder': Folder
  recent: Place[]
}

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

/** 保存時のウィンドウで、重複したときに選べる動作 */
export type WindowDuplicate = Exclude<Duplicate, 'skip'>

/** 保存時のウィンドウを開く。id はバックグラウンドが取得と重複の確認を続けるあいだの印 */
export interface SaveWindow {
  id: string
  item: SaveItem
  name: string
  place: Place
  placeLabel: string
  tags: string[]
  duplicate: WindowDuplicate
}

/** 保存時のウィンドウで決めたもの。name は利用者が変更したときだけ入る */
export interface WindowAnswer {
  name?: string
  tags: string[]
  memo: string
  place: Place
  duplicate: WindowDuplicate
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
  /** ページに読み込まれているかを確かめる */
  | { type: 'ping' }
  | { type: 'shot' }
  | { type: 'bulk' }
  /** 保存時のウィンドウ。閉じるまで答えない。キャンセルしたら null */
  | ({ type: 'save-window' } & SaveWindow)

export interface TabResponses {
  fetch: { head: Head } | { failed: FailureInfo }
  read: Chunk | { done: true } | { failed: FailureInfo }
  cancel: null
  source: string | null
  extract: Extracted
  reader: null
  ping: null
  shot: null
  bulk: null
  'save-window': WindowAnswer | null
}

/** 一括保存の画面とバックグラウンドをつなぐポートの名前。画面を閉じてポートが切れたら中止する */
export const BULK_PORT = 'bulk'

/** 一括保存の画面から、バックグラウンドへ送るもの。 */
export type BulkRequest = { type: 'start'; items: { src: string; alt: string }[]; place: Place } | { type: 'cancel' }

/** バックグラウンドから、一括保存の画面へ送るもの。index は start の items の位置 */
export type BulkEvent =
  | { type: 'item'; index: number; state: 'saved' | 'duplicate' | 'failed' }
  | { type: 'done' }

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
