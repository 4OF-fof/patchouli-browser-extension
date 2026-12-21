import type { MediaKind } from './messages.ts'
import { type Place, UNSET, isPlace } from './places.ts'

/** 帯の登録先。名前と置き場は、帯をすぐに表示できるよう覚えておき、ライブラリを読み込むたびに更新する。 */
export interface Target extends Place {
  name: string
  sub: string
}

/** 保存先を分けられる種類。shot は撮影した画像 */
export type PlaceKind = 'url' | 'image' | 'video' | 'audio' | 'note' | 'shot'

export const PLACE_KINDS: readonly PlaceKind[] = ['url', 'image', 'video', 'audio', 'note', 'shot']

/** 表示名を添えた保存先。表示名は Patchouli につながる前にも表示できるよう覚えておく */
export interface LabeledPlace extends Place {
  label: string
}

/** URL の書き換えの規則。host（とそのサブドメイン）の URL で、最初の find を replace に置き換える。 */
export interface Rule {
  on: boolean
  host: string
  find: string
  replace: string
}

/** 同じ中身の項目が保存先のライブラリにあるとき。use は既存の項目にタグを足し、both は両方を残し、skip は保存しない */
export type Duplicate = 'use' | 'both' | 'skip'

export interface Settings {
  place: Place
  /** place の表示名。Patchouli につながる前にも表示できるよう覚えておく */
  placeLabel: string
  /** 種類ごとの保存先。ない種類は place に入れる */
  kindPlaces: Partial<Record<PlaceKind, LabeledPlace>>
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
  /** 1 件を保存するときに、名前・タグ・メモ・保存先を直す窓を出す */
  saveWindow: boolean
  duplicate: Duplicate
  /** 帯とボタンを出さないサイト（ホスト） */
  hiddenSites: string[]
  rules: Rule[]
  /** 利用者が足した、保存する URL から除く引数 */
  trackingParams: string[]
}

export const MAX_TARGETS = 8

export const DEFAULTS: Settings = {
  place: UNSET,
  placeLabel: '',
  kindPlaces: {},
  tags: [],
  band: true,
  mediaButton: true,
  fetchWith: 'browser',
  sendCookies: false,
  clipMedia: { image: 'download', video: 'html', audio: 'html' },
  targets: [],
  saveWindow: false,
  duplicate: 'use',
  hiddenSites: [],
  rules: [],
  trackingParams: [],
}

const KEY = 'settings'

const texts = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])

const isRule = (r: unknown): r is Rule => {
  const x = r as Rule | null
  return (
    typeof x === 'object' &&
    x !== null &&
    typeof x.on === 'boolean' &&
    typeof x.host === 'string' &&
    typeof x.find === 'string' &&
    typeof x.replace === 'string'
  )
}

function kindPlaces(v: unknown): Settings['kindPlaces'] {
  if (typeof v !== 'object' || v === null) return {}
  const out: Settings['kindPlaces'] = {}
  for (const k of PLACE_KINDS) {
    const p = (v as Record<string, unknown>)[k]
    if (!isPlace(p)) continue
    const label = (p as Partial<LabeledPlace>).label
    out[k] = { library: p.library, folder: p.folder ?? null, label: typeof label === 'string' ? label : '' }
  }
  return out
}

function fill(v: unknown): Settings {
  const s: Settings = { ...DEFAULTS, ...(v as Partial<Settings> | undefined) }
  return {
    ...s,
    place: isPlace(s.place) ? s.place : UNSET,
    kindPlaces: kindPlaces(s.kindPlaces),
    targets: Array.isArray(s.targets) ? s.targets.filter(isPlace) : [],
    duplicate: ['use', 'both', 'skip'].includes(s.duplicate) ? s.duplicate : DEFAULTS.duplicate,
    hiddenSites: texts(s.hiddenSites),
    rules: Array.isArray(s.rules) ? s.rules.filter(isRule) : [],
    trackingParams: texts(s.trackingParams),
  }
}

export async function load(): Promise<Settings> {
  const got = await browser.storage.local.get(KEY)
  return fill(got[KEY])
}

export async function save(patch: Partial<Settings>): Promise<Settings> {
  const next = { ...(await load()), ...patch }
  await browser.storage.local.set({ [KEY]: next })
  return next
}

/** 書き出した設定で置き換える。知らない項目は捨て、欠けている項目は既定にする。 */
export async function restore(v: object): Promise<Settings> {
  const known = Object.fromEntries(Object.entries(v).filter(([k]) => k in DEFAULTS))
  const next = fill(known)
  await browser.storage.local.set({ [KEY]: next })
  return next
}

/** kind を保存する既定の場所。 */
export function placeFor(s: Settings, kind: PlaceKind): Place {
  const k = s.kindPlaces[kind]
  return k ? { library: k.library, folder: k.folder } : s.place
}

/** placeFor の表示名として覚えているもの。 */
export const placeLabelFor = (s: Settings, kind: PlaceKind) => s.kindPlaces[kind]?.label ?? s.placeLabel

/** host が hiddenSites のサイト（とそのサブドメイン）か。 */
export const isHidden = (hiddenSites: string[], host: string) => {
  const h = host.toLowerCase()
  return hiddenSites.some((s) => {
    const x = s.trim().toLowerCase()
    return x !== '' && (h === x || h.endsWith(`.${x}`))
  })
}

export function watch(fn: (s: Settings) => void) {
  browser.storage.onChanged.addListener((changes, area) => {
    const c = changes[KEY]
    if (area === 'local' && c) fn(fill(c.newValue))
  })
}
