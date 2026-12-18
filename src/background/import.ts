import { type Chunk, type Head, open, toBase64 } from '../lib/fetch.ts'
import type { MediaKind, TabRequest, TabResponses } from '../lib/messages.ts'
import { type Place, placeParams } from '../lib/places.ts'
import { Failed } from '../lib/reasons.ts'
import { type Settings, load as loadSettings } from '../lib/settings.ts'
import { cleanUrl } from '../lib/tracking.ts'
import { cookieFor, isIsolated } from './cookies.ts'
import { IMAGE_ACCEPT, fullReferer, refererFor, withReferer } from './headers.ts'
import * as native from './native.ts'
import { hostOf, request, slot } from './queue.ts'
import { type Page, askTab } from './tab.ts'

export interface Item {
  id: string
  name: string
  /** importUrl で、リダイレクト後の URL */
  final?: string
}

export interface FileJob {
  src: string
  kind: MediaKind
  page: Page
  place: Place
  tags: string[]
  /** 名前を決める手がかり（alt やページの題名） */
  fallback: string
  signal?: AbortSignal
}

/** 配信形式の音声・動画で、ファイルとしては取得できない。 */
export class Streaming extends Error {}

/** page はページの中、background は拡張機能、core は Patchouli が取得する。 */
type Route = 'page' | 'background' | 'core'

interface Context {
  job: FileJob
  settings: Settings
  tab: browser.tabs.Tab | undefined
  /** 取得した日時（RFC 3339） */
  at: string
  web: boolean
}

interface Source {
  head: Head
  next(): Promise<Chunk | undefined>
  close(): void
}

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

/** ファイルを取得して取り込む。名前はコアが手がかりから決める。 */
export async function importFile(job: FileJob): Promise<Item> {
  const { src, kind, page, signal } = job
  if (kind !== 'image' && isStreamUrl(src)) throw new Streaming()
  // コアにつないでいるあいだは、Chrome の Service Worker も Firefox のバックグラウンドも、長い取得の途中で止まらない
  await native.open()
  const tab = page.tabId !== undefined ? await browser.tabs.get(page.tabId).catch(() => undefined) : undefined
  const ctx: Context = {
    job,
    settings: await loadSettings(),
    tab,
    at: new Date().toISOString(),
    web: /^https?:/i.test(src),
  }
  let last: unknown = new Failed({ reason: 'network' }, 'browser')
  for (const route of routesOf(ctx)) {
    try {
      return route === 'core' ? await viaCore(ctx) : await viaBrowser(route, ctx)
    } catch (e) {
      last = e
      if (signal?.aborted || !fallsThrough(route, e)) break
    }
  }
  // MediaSource の blob: は読めない
  if (kind !== 'image' && /^blob:/i.test(src) && last instanceof Failed && last.by === 'browser') throw new Streaming()
  throw last
}

async function viaCore({ job, settings, tab, at }: Context): Promise<Item> {
  const { src, kind, page, place, tags, fallback } = job
  const referer = refererFor(page.url, src)
  const cookie = settings.sendCookies ? await cookieFor(src, tab, page.frameId) : undefined
  const pageUrl = cleanUrl(page.url)
  const params = {
    url: src,
    ...(pageUrl && { page: pageUrl }),
    ...(cookie && { cookie }),
    userAgent: navigator.userAgent,
    ...(kind === 'image' && { accept: IMAGE_ACCEPT }),
    ...(fallback && { fallback }),
    expect: kind,
    custom: { file: src, at },
    ...placeParams(place),
    tags,
  }
  const call = (ref: string | undefined) => native.call<Item>('items.importUrl', { ...params, ...(ref && { referer: ref }) })
  let it: Item
  try {
    it = await call(referer)
  } catch (e) {
    const full = fullReferer(page.url)
    if (!(e instanceof Failed && e.status === 403 && full && full !== referer)) throw e
    it = await call(full)
  }
  if (it.final && it.final !== src)
    await native.call('items.update', { library: place.library, ids: [it.id], custom: { final: it.final } }).catch(() => {})
  return it
}

async function viaBrowser(route: 'page' | 'background', ctx: Context): Promise<Item> {
  const { job, at, web } = ctx
  const { src, kind, page, place, tags, fallback, signal } = job
  const source = route === 'page' ? await pageSource(ctx) : await backgroundSource(ctx)
  let upload: string | undefined
  try {
    upload = await send(source, signal)
    const { head } = source
    const pageUrl = cleanUrl(page.url)
    return await native.call<Item>('items.importData', {
      upload,
      ...(head.disposition && { disposition: head.disposition }),
      ...(web && { file: src, final: head.final }),
      ...(fallback && { fallback }),
      ...(head.type && { type: head.type }),
      expect: kind,
      ...(pageUrl && { url: pageUrl }),
      custom: { ...(web && { file: src, ...(head.final !== src && { final: head.final }) }), at },
      ...placeParams(place),
      tags,
    })
  } catch (e) {
    if (upload) void native.call('uploads.cancel', { upload }).catch(() => {})
    throw e
  } finally {
    source.close()
  }
}

/** 本文を読みながら、前の append の答えを待って次を送る。 */
async function send(source: Source, signal: AbortSignal | undefined): Promise<string> {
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
    void native.call('uploads.cancel', { upload }).catch(() => {})
    throw e
  }
}

/** ページの中での取得。本文はページから CHUNK ずつ受け取る。 */
async function pageSource({ job, web }: Context): Promise<Source> {
  const { src, kind, page, signal } = job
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
async function backgroundSource({ job }: Context): Promise<Source> {
  const { src, kind, page, signal } = job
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
