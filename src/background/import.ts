import { CHUNK, type Chunk, type Head, open, toBase64 } from '../lib/fetch.ts'
import type { MediaKind, TabRequest, TabResponses } from '../lib/messages.ts'
import { type Place, placeParams } from '../lib/places.ts'
import { Failed, type Reason } from '../lib/reasons.ts'
import { rewrite } from '../lib/rules.ts'
import { type Duplicate, type Settings, load as loadSettings } from '../lib/settings.ts'
import { cleanUrl } from '../lib/tracking.ts'
import { cookieFor, isIsolated } from './cookies.ts'
import { IMAGE_ACCEPT, fullReferer, refererFor, withReferer } from './headers.ts'
import * as native from './native.ts'
import { hostOf, request, slot } from './queue.ts'
import { type Page, askTab } from './tab.ts'

export interface Item {
  id: string
  name: string
  /** 入っているフォルダ。ライブラリの直下なら null */
  folder?: string | null
  /** duplicate が use か skip で、同じ内容の既存の項目を返した */
  duplicate?: boolean
}

export interface FileJob {
  src: string
  kind: MediaKind
  page: Page
  place: Place
  tags: string[]
  /** 名前を決める手がかり（alt やページの題名） */
  fallback: string
  /** 利用者が決めた名前。省くとコアが決める */
  name?: string
  duplicate?: Duplicate
  signal?: AbortSignal
}

/** 取得して upload に入れたファイル。 */
export interface Fetched {
  upload: string
  /** 取得した URL。書き換えの規則に当たれば書き換えた URL */
  src: string
  rewritten: boolean
  web: boolean
  /** 取得した日時（RFC 3339） */
  at: string
  type?: string
  disposition?: string
  /** リダイレクト後の URL */
  final?: string
}

/** 配信形式の音声・動画で、ファイルとしては取得できない。 */
export class Streaming extends Error {}

/** page はページの中、background は拡張機能、core は Patchouli が取得する。 */
type Route = 'page' | 'background' | 'core'

interface Context {
  job: FileJob
  /** 取得する URL */
  src: string
  settings: Settings
  tab: browser.tabs.Tab | undefined
  web: boolean
}

interface Source {
  head: Head
  next(): Promise<Chunk | undefined>
  close(): void
}

type Got = Pick<Fetched, 'upload' | 'type' | 'disposition' | 'final'>

/** 書き換えた URL がこの理由で失敗したら、元の URL で取り直す。 */
const UNREWRITTEN = new Set<Reason>(['notFound', 'http', 'unauthorized', 'notMedia', 'empty'])
const retriesOriginal = (e: unknown) => e instanceof Failed && UNREWRITTEN.has(e.reason)

/** 画像・音声・動画の代わりに返された Web ページなど。書き換えた URL では取り込む前に見分ける。 */
const isPage = (type: string | undefined) =>
  !!type && /^\s*(text\/(html|plain)|application\/(xhtml\+xml|json))\b/i.test(type)

export const cancelUpload = (upload: string) =>
  native.call('uploads.cancel', { upload }).then(
    () => {},
    () => {},
  )

const isStreamUrl = (src: string) => {
  try {
    return /\.(m3u8|mpd)$/i.test(new URL(src).pathname)
  } catch {
    return false
  }
}

/**
 * ブラウザで取得するときは、ページの中で試してから拡張機能で取得する。ほかの Cookie ストアのタブでは、拡張機能の代わりに Patchouli に任せる。
 * Patchouli で取得する設定では、ボット対策で弾かれたときだけブラウザで取り直す。data: と blob: はページの中でしか読めない。
 */
function routesOf({ job, settings, tab, web }: Context): Route[] {
  const inPage: Route[] = job.page.tabId !== undefined ? ['page'] : []
  if (!web) return inPage.length ? inPage : ['background']
  const isolated = isIsolated(tab)
  const inBrowser: Route[] = isolated ? inPage : [...inPage, 'background']
  if (settings.fetchWith === 'patchouli') return ['core', ...inBrowser]
  return isolated ? [...inPage, 'core'] : inBrowser
}

function fallsThrough(route: Route, e: unknown): boolean {
  if (!(e instanceof Failed)) return false
  if (route === 'core') return e.reason === 'challenge'
  return e.by === 'browser' && e.reason !== 'tooLarge'
}

/** ファイルを取得して upload に入れる。書き換えの規則に当たれば書き換えた URL を先に試す。original なら元の URL だけを取得する。 */
export async function fetchFile(job: FileJob, original = false): Promise<Fetched> {
  const { src, kind, page, signal } = job
  if (kind !== 'image' && isStreamUrl(src)) throw new Streaming()
  // コアにつないでいるあいだは、Chrome の Service Worker も Firefox のバックグラウンドも、長い取得の途中で止まらない
  await native.open()
  const settings = await loadSettings()
  const tab = page.tabId !== undefined ? await browser.tabs.get(page.tabId).catch(() => undefined) : undefined
  const at = new Date().toISOString()
  const context = (url: string): Context => ({ job, src: url, settings, tab, web: /^https?:/i.test(url) })
  const next = original ? undefined : rewrite(src, settings.rules)
  if (next) {
    const f = await fetchFrom(context(next), at).catch((e: unknown) => {
      if (signal?.aborted || !retriesOriginal(e)) throw e
      return undefined
    })
    if (f && !isPage(f.type)) return { ...f, rewritten: true }
    if (f) void cancelUpload(f.upload)
  }
  return { ...(await fetchFrom(context(src), at)), rewritten: false }
}

async function fetchFrom(ctx: Context, at: string): Promise<Omit<Fetched, 'rewritten'>> {
  const { job, src, web } = ctx
  const { kind, signal } = job
  let last: unknown = new Failed({ reason: 'network' }, 'browser')
  for (const route of routesOf(ctx)) {
    try {
      const got = route === 'core' ? await viaCore(ctx) : await viaBrowser(route, ctx)
      if (signal?.aborted) {
        void cancelUpload(got.upload)
        throw signal.reason
      }
      return { ...got, src, web, at }
    } catch (e) {
      last = e
      if (signal?.aborted || !fallsThrough(route, e)) break
    }
  }
  // MediaSource の blob: は読めない
  if (kind !== 'image' && /^blob:/i.test(src) && last instanceof Failed && last.by === 'browser') throw new Streaming()
  throw last
}

/** 取得したファイルを取り込む。名前は利用者が決めていなければコアが手がかりから決める。 */
async function importFetched(f: Fetched, job: FileJob): Promise<Item> {
  const { kind, page, place, tags, fallback, name, duplicate, signal } = job
  signal?.throwIfAborted()
  const pageUrl = cleanUrl(page.url, (await loadSettings()).trackingParams)
  const final = f.final && f.final !== f.src ? f.final : undefined
  return native.call<Item>('items.importData', {
    upload: f.upload,
    ...(f.disposition && { disposition: f.disposition }),
    ...(f.web && { file: f.src, ...(f.final && { final: f.final }) }),
    ...(name ? { name } : fallback && { fallback }),
    ...(f.type && { type: f.type }),
    expect: kind,
    ...(pageUrl && { url: pageUrl }),
    custom: { ...(f.web && { file: f.src, ...(final && { final }) }), at: f.at },
    ...(duplicate && { duplicate }),
    ...placeParams(place),
    tags,
  })
}

/**
 * ファイルを取得して取り込む。fetched は先に始めておいた取得。
 * 書き換えた URL の中身が画像・音声・動画でなければ、元の URL で取り直す。失敗したら upload を捨てる。
 */
export async function importFile(job: FileJob, fetched?: Promise<Fetched>): Promise<Item> {
  const f = await (fetched ?? fetchFile(job))
  try {
    return await importFetched(f, job)
  } catch (e) {
    void cancelUpload(f.upload)
    if (!f.rewritten || job.signal?.aborted || !retriesOriginal(e)) throw e
  }
  const g = await fetchFile(job, true)
  try {
    return await importFetched(g, job)
  } catch (e) {
    void cancelUpload(g.upload)
    throw e
  }
}

async function viaCore({ job, src, settings, tab }: Context): Promise<Got> {
  const { kind, page } = job
  const referer = refererFor(page.url, src)
  const cookie = settings.sendCookies ? await cookieFor(src, tab, page.frameId) : undefined
  const pageUrl = cleanUrl(page.url, settings.trackingParams)
  const params = {
    url: src,
    ...(pageUrl && { page: pageUrl }),
    ...(cookie && { cookie }),
    userAgent: navigator.userAgent,
    ...(kind === 'image' && { accept: IMAGE_ACCEPT }),
  }
  const call = (ref: string | undefined) =>
    native.call<Got & { final: string }>('uploads.fetch', { ...params, ...(ref && { referer: ref }) })
  let got: Got
  try {
    got = await call(referer)
  } catch (e) {
    const full = fullReferer(page.url)
    if (!(e instanceof Failed && e.status === 403 && full && full !== referer)) throw e
    got = await call(full)
  }
  return {
    upload: got.upload,
    ...(got.final && { final: got.final }),
    ...(got.type && { type: got.type }),
    ...(got.disposition && { disposition: got.disposition }),
  }
}

async function viaBrowser(route: 'page' | 'background', ctx: Context): Promise<Got> {
  const source = route === 'page' ? await pageSource(ctx) : await backgroundSource(ctx)
  try {
    const upload = await send(source, ctx.job.signal)
    const { head } = source
    return {
      upload,
      final: head.final,
      ...(head.type && { type: head.type }),
      ...(head.disposition && { disposition: head.disposition }),
    }
  } finally {
    source.close()
  }
}

/** 本文を読みながら、前の append の答えを待って次を送る。 */
async function send(source: Pick<Source, 'next'>, signal: AbortSignal | undefined): Promise<string> {
  let chunk = await source.next()
  if (!chunk) throw new Failed({ reason: 'empty' }, 'browser')
  const { upload } = await native.call<{ upload: string }>('uploads.begin')
  try {
    let offset = 0
    while (chunk) {
      signal?.throwIfAborted()
      await native.call('uploads.append', { upload, offset, data: chunk.data })
      offset += chunk.size
      chunk = await source.next()
    }
    return upload
  } catch (e) {
    void cancelUpload(upload)
    throw e
  }
}

/** 手元のバイト列を upload に入れる。 */
export function uploadBytes(bytes: Uint8Array): Promise<string> {
  let at = 0
  return send(
    {
      async next() {
        if (at >= bytes.length) return undefined
        const part = bytes.subarray(at, at + CHUNK)
        at += part.length
        return { data: toBase64(part), size: part.length }
      },
    },
    undefined,
  )
}

/** ページの中での取得。本文はページから CHUNK ずつ受け取る。 */
async function pageSource({ job, src, web }: Context): Promise<Source> {
  const { kind, page, signal } = job
  const id = crypto.randomUUID()
  const release = web ? await slot(hostOf(src), signal) : () => {}
  const ask = async <R extends TabRequest>(msg: R) => {
    try {
      return await askTab(page, msg)
    } catch {
      throw new Failed({ reason: 'network' }, 'browser')
    }
  }
  let finished = false
  const cancel = () => {
    if (finished) return
    finished = true
    void askTab(page, { type: 'cancel', id }).catch(() => {})
  }
  const close = () => {
    signal?.removeEventListener('abort', cancel)
    cancel()
    release()
  }
  signal?.addEventListener('abort', cancel, { once: true })
  let opened: TabResponses['fetch']
  try {
    opened = await ask({ type: 'fetch', id, url: src, ...(web && kind === 'image' && { accept: IMAGE_ACCEPT }) })
  } catch (e) {
    close()
    throw e
  }
  if ('failed' in opened) {
    finished = true
    close()
    throw new Failed(opened.failed, 'browser')
  }
  return {
    head: opened.head,
    async next() {
      signal?.throwIfAborted()
      const r = await ask({ type: 'read', id })
      if ('failed' in r) {
        finished = true
        throw new Failed(r.failed, 'browser')
      }
      if ('done' in r) {
        finished = true
        return undefined
      }
      return r
    },
    close,
  }
}

/** 拡張機能での取得。ページと同じ Referer と Accept を付け、待ち行列の決まりで取り直す。403 のときだけページの URL 全体を Referer にして 1 回取り直す。 */
async function backgroundSource({ job, src }: Context): Promise<Source> {
  const { kind, page, signal } = job
  const accept = kind === 'image' ? IMAGE_ACCEPT : undefined
  const attempt = (referer: string | undefined) =>
    request(src, () => withReferer(src, referer, () => open(src, { accept, signal })), signal)
  const referer = refererFor(page.url, src)
  let got: Awaited<ReturnType<typeof attempt>>
  try {
    got = await attempt(referer)
  } catch (e) {
    const full = fullReferer(page.url)
    if (!(e instanceof Failed && e.status === 403 && full && full !== referer)) throw e
    got = await attempt(full)
  }
  const { value: download, release } = got
  return {
    head: download.head,
    async next() {
      const bytes = await download.next()
      return bytes && { data: toBase64(bytes), size: bytes.length }
    },
    close() {
      download.cancel()
      release()
    },
  }
}
