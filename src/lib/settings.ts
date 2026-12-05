import type { MediaKind } from './messages.ts'
import { type Place, type PlaceIcon, ROOT } from './places.ts'

/** 帯の登録先。名前と種類は、帯をすぐに表示できるよう覚えておき、ライブラリを読み込むたびに更新する。 */
export interface Target extends Place {
  name: string
  sub: string
  icon: PlaceIcon
}

export interface Settings {
  /** 保存先のライブラリの ID。空なら未選択 */
  library: string
  /** library の表示名。Patchouli につながる前にも表示できるよう覚えておく */
  libraryLabel: string
  place: Place
  /** place の表示名。Patchouli につながる前にも表示できるよう覚えておく */
  placeLabel: string
  tags: string[]
  band: boolean
  mediaButton: boolean
  /** 画像・音声・動画を取得するもの。browser は拡張機能がブラウザの通信で取り、patchouli は Patchouli がダウンロードする */
  fetchWith: 'browser' | 'patchouli'
  /** Patchouli がダウンロードするときに、ダウンロード先のサイトの Cookie をわたす */
  sendCookies: boolean
  /** Markdown で保存するときの画像・動画・音声。download は素材として取り込んで埋め込み、html はタグのまま残す */
  clipMedia: Record<MediaKind, 'download' | 'html'>
  targets: Target[]
}

export const MAX_TARGETS = 8

export const DEFAULTS: Settings = {
  library: '',
  libraryLabel: '',
  place: ROOT,
  placeLabel: 'フォルダなし',
  tags: [],
  band: true,
  mediaButton: true,
  fetchWith: 'browser',
  sendCookies: false,
  clipMedia: { image: 'download', video: 'html', audio: 'html' },
  targets: [],
}

const KEY = 'settings'

const fill = (v: unknown): Settings => ({ ...DEFAULTS, ...(v as Partial<Settings> | undefined) })

export async function load(): Promise<Settings> {
  const got = await browser.storage.local.get(KEY)
  return fill(got[KEY])
}

export async function save(patch: Partial<Settings>): Promise<Settings> {
  const next = { ...(await load()), ...patch }
  await browser.storage.local.set({ [KEY]: next })
  return next
}

export function watch(fn: (s: Settings) => void) {
  browser.storage.onChanged.addListener((changes, area) => {
    const c = changes[KEY]
    if (area === 'local' && c) fn(fill(c.newValue))
  })
}
