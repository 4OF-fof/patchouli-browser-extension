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

/** Patchouli で指定できるライブラリ。 */
export interface LibraryChoice {
  id: string
  name: string
  /** Patchouli で開いているか */
  current: boolean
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
  | { type: 'open-app'; id?: string }
  | { type: 'reader'; tabId: number }
  | { type: 'retry'; key: string }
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
  /** 一緒に保存した素材。保存先を変えると、一緒に移動する */
  attached?: string[]
  /** 取り込み終えたファイルの件数と、取り込む件数 */
  done?: number
  total?: number
  error?: string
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

export function ask<R extends Request>(req: R): Promise<Responses[R['type']]> {
  return browser.runtime.sendMessage(req) as Promise<Responses[R['type']]>
}

export const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e))
