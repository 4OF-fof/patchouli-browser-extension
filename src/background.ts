import { safeName } from './background/files.ts'
import {
  type Fetched,
  type FileJob,
  type Item,
  Streaming,
  cancelUpload,
  fetchFile,
  importFile,
  uploadBytes,
} from './background/import.ts'
import * as native from './background/native.ts'
import { TOTAL } from './background/queue.ts'
import { recentPlaces, remember } from './background/recent.ts'
import { capture } from './background/shot.ts'
import { type Page, askTab } from './background/tab.ts'
import {
  BULK_PORT,
  type Broadcast,
  type BulkEvent,
  type BulkRequest,
  type Request,
  type SaveItem,
  type WindowAnswer,
  answer,
  errorText,
  imageToken,
} from './lib/messages.ts'
import {
  type Folder,
  type Library,
  type Place,
  type Places,
  describe,
  exists,
  placeName,
  placeParams,
} from './lib/places.ts'
import { failureText, streamText } from './lib/reasons.ts'
import {
  type Duplicate,
  type Settings,
  load as loadSettings,
  placeFor,
  save as saveSettings,
} from './lib/settings.ts'
import { cleanUrl } from './lib/tracking.ts'

interface ItemJob {
  type: 'item'
  item: SaveItem
  page: Page
  place: Place
  tags: string[]
}

interface MarkdownJob {
  type: 'markdown'
  page: Page
  place: Place
  tags: string[]
}

/** 撮影した PNG。 */
interface ShotJob {
  type: 'shot'
  bytes: Uint8Array
  page: Page
  place: Place
  tags: string[]
}

type Job = ItemJob | MarkdownJob | ShotJob

/** 保存の仕方。name・memo は保存時のウィンドウで決めたもの、fetched はウィンドウを開いたときに始めた取得。 */
interface Options {
  duplicate: Duplicate
  name?: string
  memo?: string
  fetched?: Promise<Fetched>
  signal?: AbortSignal
}

const hostOf = (url: string | undefined) => {
  try {
    return url ? new URL(url).host : ''
  } catch {
    return ''
  }
}

/** ページの題名か、なければホストから作る名前。Web のファイルの名前は CDN の長い ID や「image」のようなものが多いので使わない。 */
const pageName = (page: Page, fallback: string) => safeName(page.title ?? '') || hostOf(page.url) || fallback

async function libraries(): Promise<Library[]> {
  const list = await native.call<Library[]>('libraries.list')
  return list.map(({ id, name, secret, locked }) => ({ id, name, secret, locked }))
}

async function folders(library: string): Promise<Folder[]> {
  return (await native.call<{ folders: Folder[] }>('folders.list', { library })).folders
}

async function places(library: string): Promise<Places> {
  const [f, t] = await Promise.all([folders(library), native.call<{ tag: string }[]>('tags.list', { library })])
  return { folders: f, tags: t.map((x) => x.tag) }
}

/** 既定の保存先と帯の登録先の表示名を、ライブラリとフォルダの今の名前に合わせる。鍵の開いていない秘匿ライブラリは読まない。 */
async function refreshLabels() {
  const libs = await libraries()
  const s = await loadSettings()
  const loaded = new Map<string, Folder[]>()
  const all = [s.place, ...Object.values(s.kindPlaces), ...s.targets]
  for (const id of new Set(all.filter((p) => p.folder).map((p) => p.library))) {
    if (!libs.some((l) => l.id === id && !l.locked)) continue
    const f = await folders(id).catch(() => undefined)
    if (f) loaded.set(id, f)
  }
  const known = (p: Place) => {
    const lib = libs.find((l) => l.id === p.library)
    const f = loaded.get(p.library) ?? []
    return lib && exists(f, p) ? { lib, f } : undefined
  }
  let changed = false
  const targets = s.targets.map((t) => {
    const k = known(t)
    if (!k) return t
    const d = describe(k.lib, k.f, t)
    if (d.name === t.name && d.sub === t.sub) return t
    changed = true
    return { ...t, ...d }
  })
  const labelOf = (p: Place, label: string) => {
    const k = known(p)
    return k ? placeName(k.lib, k.f, p) : label
  }
  const placeLabel = labelOf(s.place, s.placeLabel)
  if (placeLabel !== s.placeLabel) changed = true
  const kindPlaces = Object.fromEntries(
    Object.entries(s.kindPlaces).map(([kind, p]) => {
      const label = labelOf(p, p.label)
      if (label !== p.label) changed = true
      return [kind, { ...p, label }]
    }),
  )
  if (changed) await saveSettings({ targets, placeLabel, kindPlaces })
}

async function labelOf(p: Place): Promise<string> {
  const lib = (await libraries().catch(() => [])).find((l) => l.id === p.library)
  const f = p.folder ? await folders(p.library).catch(() => undefined) : undefined
  return placeName(lib, f, p)
}

function broadcast(msg: Broadcast) {
  browser.runtime.sendMessage(msg).catch(() => {})
}

native.onStatus((status) => {
  broadcast({ type: 'status-changed', status })
  if (status.state === 'connected') void refreshLabels().catch(() => {})
})

native.onEvent((event) => {
  if (event !== 'libraries.changed') return
  broadcast({ type: 'libraries-changed' })
  void refreshLabels().catch(() => {})
})

const escapeAlt = (s: string) => s.replace(/[[\]\\]/g, '\\$&')

/** 本文を抜き出したノートを作る。取り込む設定の画像・動画・音声は素材として取り込み、ノートに埋め込む。 */
async function clipMarkdown(job: MarkdownJob, name: string, o: Options): Promise<Item> {
  const { page, place, tags } = job
  const { signal } = o
  const got = await askTab(page, { type: 'extract' }).catch(() => {
    throw new Error('このページの本文は抽出できません')
  })
  const s = await loadSettings()
  let body = got.markdown
  for (const [i, m] of got.media.entries()) {
    let embed = m.html
    if (s.clipMedia[m.kind] === 'download') {
      try {
        const file: FileJob = { src: m.src, kind: m.kind, page, place, tags: [], name, signal }
        const it = await importFile({ ...file, duplicate: o.duplicate })
        embed = `![${escapeAlt(it.name)}](patchouli:${it.id})`
      } catch {
        signal?.throwIfAborted()
        embed = m.kind === 'image' ? `![${escapeAlt(m.alt)}](<${m.src}>)` : m.html
      }
    }
    body = body.replaceAll(imageToken(i), embed)
  }
  const url = cleanUrl(page.url, s.trackingParams)
  return native.call<Item>('notes.create', {
    name: safeName(got.title) || name,
    body,
    ...(url && { url }),
    ...placeParams(place),
    tags,
  })
}

function nameOf(job: Job): string {
  if (job.type === 'markdown') return pageName(job.page, 'ノート')
  if (job.type === 'shot') return pageName(job.page, 'スクリーンショット')
  const { item } = job
  if (item.kind === 'url') return (item.title && item.title.length <= 100 && safeName(item.title)) || hostOf(item.url) || item.url
  return pageName(job.page, item.kind)
}

async function addLink(url: string, name: string, page: Page, place: Place, tags: string[]): Promise<Item> {
  const { trackingParams } = await loadSettings()
  const pageUrl = cleanUrl(page.url, trackingParams)
  return native.call<Item>('items.addLink', {
    url: cleanUrl(url, trackingParams),
    ...(pageUrl && { page: pageUrl }),
    ...(name && { name }),
    ...placeParams(place),
    tags,
  })
}

async function importShot(job: ShotJob, name: string, duplicate: Duplicate): Promise<Item> {
  const { page, place, tags } = job
  const upload = await uploadBytes(job.bytes)
  const pageUrl = cleanUrl(page.url, (await loadSettings()).trackingParams)
  try {
    return await native.call<Item>('items.importData', {
      upload,
      type: 'image/png',
      fallback: name,
      expect: 'image',
      ...(pageUrl && { url: pageUrl }),
      custom: { at: new Date().toISOString() },
      duplicate,
      ...placeParams(place),
      tags,
    })
  } catch (e) {
    void cancelUpload(upload)
    throw e
  }
}

/** 保存した項目。stream は配信形式の音声・動画の代わりに、ページの URL を保存したもの。 */
interface Saved {
  item: Item
  stream?: boolean
}

const linkName = (title: string | undefined) => (title && title.length <= 100 ? safeName(title) : '')

async function save(job: Job, name: string, o: Options): Promise<Saved> {
  if (job.type === 'markdown') return { item: await clipMarkdown(job, name, o) }
  if (job.type === 'shot') return { item: await importShot(job, name, o.duplicate) }
  const { item, page, place, tags } = job
  if (item.kind === 'url') return { item: await addLink(item.url, o.name ?? linkName(item.title), page, place, tags) }
  try {
    const file: FileJob = { src: item.src, kind: item.kind, page, place, tags, name: o.name ?? name, signal: o.signal }
    return { item: await importFile({ ...file, duplicate: o.duplicate }, o.fetched) }
  } catch (e) {
    if (!(e instanceof Streaming) || !page.url) throw e
    return { item: await addLink(page.url, linkName(page.title), page, place, tags), stream: true }
  }
}

/** 同じ内容の項目があったため、新しくは保存しなかったときの知らせ。 */
function duplicateText(name: string, where: string, duplicate: Duplicate, tagged: boolean): string {
  const exists = where ? `「${where}」に存在するため` : 'すでに存在するため'
  if (duplicate === 'skip') return `「${name}」は${exists}、保存をスキップしました`
  if (tagged) return `「${name}」は${exists}、既存の項目にタグを追加しました`
  return where ? `「${name}」は「${where}」にすでに存在します` : `「${name}」はすでに存在します`
}

/** 保存して、結果をコアの Popup で知らせる。signal で中止したときは知らせない。 */
async function run(job: Job, o: Options): Promise<boolean> {
  const name = nameOf(job)
  try {
    if (!job.place.library) throw new Error('既定の保存先が選択されていません')
    const { item: it, stream } = await save(job, name, o)
    if (it.duplicate && o.duplicate !== 'both') {
      const where = await labelOf({ library: job.place.library, folder: it.folder ?? null })
      await native.notice('info', duplicateText(name, where, o.duplicate, job.tags.length > 0))
      return true
    }
    void remember(job.place).catch(() => {})
    const memoFailed = o.memo
      ? await native.call('items.update', { library: job.place.library, ids: [it.id], memo: o.memo }).then(
          () => undefined,
          (e: unknown) => errorText(e),
        )
      : undefined
    const where = await labelOf(job.place)
    const what = job.type === 'markdown' ? `ノート「${it.name}」` : `「${it.name}」`
    await native.notice(
      'info',
      stream ? streamText(name, where) : where ? `${what}を「${where}」に保存しました` : `${what}を保存しました`,
    )
    if (memoFailed) await native.notice('error', `「${it.name}」のメモの保存に失敗しました：${memoFailed}`)
    return true
  } catch (e) {
    if (!o.signal?.aborted) await native.notice('error', failureText(name, e))
    return false
  }
}

/** 保存時のウィンドウを開いているあいだの取得。ウィンドウが重複の確認に使う。 */
const windows = new Map<string, Promise<Fetched> | undefined>()
const STALE_UPLOAD = 9 * 60 * 1000

/**
 * ページの右上に保存時のウィンドウを出し、開いているあいだに取得を始める。拡張機能が動かないページでは、ウィンドウを出さずに保存する。
 * ウィンドウはフレームの中の項目でもページの最上位に出し、取得は項目のあるフレームで行う。
 */
async function viaWindow(job: ItemJob, s: Settings): Promise<boolean> {
  const top: Page = { tabId: job.page.tabId, frameId: 0 }
  try {
    await askTab(top, { type: 'ping' })
  } catch {
    return run(job, { duplicate: s.duplicate })
  }
  const { item, page } = job
  const id = crypto.randomUUID()
  const ctl = new AbortController()
  const shown = nameOf(job)
  const fetched =
    item.kind === 'url'
      ? undefined
      : fetchFile({ src: item.src, kind: item.kind, page, place: job.place, tags: job.tags, name: shown, signal: ctl.signal })
  fetched?.catch(() => {})
  windows.set(id, fetched)
  const opened = Date.now()
  let got: WindowAnswer | null = null
  try {
    got = await askTab(
      top,
      {
        type: 'save-window',
        id,
        item,
        name: shown,
        place: job.place,
        placeLabel: await labelOf(job.place),
        tags: job.tags,
        duplicate: s.duplicate === 'both' ? 'both' : 'use',
      },
      { inject: false },
    )
  } catch {
    got = null
  } finally {
    windows.delete(id)
  }
  if (!got) {
    ctl.abort()
    void fetched?.then(
      (f) => cancelUpload(f.upload),
      () => {},
    )
    return false
  }
  // コアは 10 分 append のない upload を捨てるので、長く開いていたら取り直す
  const stale = Date.now() - opened > STALE_UPLOAD
  if (stale)
    void fetched?.then(
      (f) => cancelUpload(f.upload),
      () => {},
    )
  const { name, memo, duplicate, place, tags } = got
  return run({ ...job, place, tags }, { duplicate, ...(name && { name }), ...(memo && { memo }), ...(!stale && { fetched }) })
}

/** 1 件の保存。設定で保存時のウィンドウを出すなら、ウィンドウで決めてから保存する。 */
function saveOne(job: ItemJob, s: Settings): Promise<boolean> {
  return s.saveWindow ? viaWindow(job, s) : run(job, { duplicate: s.duplicate })
}

async function duplicatesOf(id: string, library: string): Promise<{ where: string } | null> {
  const f = await windows.get(id)?.catch(() => undefined)
  if (!f) return null
  const { items } = await native.call<{ items: Item[] }>('items.duplicates', { library, upload: f.upload })
  const first = items[0]
  return first ? { where: await labelOf({ library, folder: first.folder ?? null }) } : null
}

async function handle(msg: Request, sender: browser.runtime.MessageSender): Promise<unknown> {
  switch (msg.type) {
    case 'status':
      native.open().catch(() => {})
      return native.current()
    case 'libraries':
      return libraries()
    case 'places':
      return places(msg.library)
    case 'clip': {
      const tab = await browser.tabs.get(msg.tabId)
      const page: Page = { tabId: tab.id, frameId: 0, url: tab.url, title: tab.title }
      const { tags } = msg
      const s = await loadSettings()
      const { duplicate } = s
      const place = msg.place ?? placeFor(s, msg.mode === 'markdown' ? 'note' : 'url')
      if (msg.mode === 'markdown') void run({ type: 'markdown', page, place, tags }, { duplicate })
      else if (tab.url)
        void run({ type: 'item', item: { kind: 'url', url: tab.url, title: tab.title }, page, place, tags }, { duplicate })
      return null
    }
    case 'save': {
      const s = await loadSettings()
      const page: Page = {
        tabId: sender.tab?.id,
        frameId: sender.frameId,
        url: sender.tab?.url ?? sender.url,
        title: sender.tab?.title,
      }
      return saveOne({ type: 'item', item: msg.item, page, place: msg.target ?? placeFor(s, msg.item.kind), tags: s.tags }, s)
    }
    case 'reader':
      await toggleReader(msg.tabId)
      return null
    case 'shot':
      await askTab(page(msg.tabId), { type: 'shot' }).catch(() => {
        throw new Error('このページは撮影できません')
      })
      return null
    case 'capture': {
      const tab = sender.tab
      if (tab?.id === undefined) return null
      const s = await loadSettings()
      let bytes: Uint8Array
      try {
        bytes = await capture(tab.windowId, msg.rect, msg.dpr)
      } catch (e) {
        await native.notice('error', `撮影に失敗しました：${errorText(e)}`)
        return null
      }
      const shot: ShotJob = {
        type: 'shot',
        bytes,
        page: { ...page(tab.id), url: tab.url, title: tab.title },
        place: placeFor(s, 'shot'),
        tags: s.tags,
      }
      void run(shot, { duplicate: s.duplicate })
      return null
    }
    case 'bulk':
      await askTab(page(msg.tabId), { type: 'bulk' }).catch(() => {
        throw new Error('このページの画像はまとめて保存できません')
      })
      return null
    case 'duplicates':
      return duplicatesOf(msg.id, msg.library)
    case 'create-folder':
      return native.call<Folder>('folders.create', { library: msg.library, name: msg.name })
    case 'recent':
      return recentPlaces()
    case 'cookie-permission':
      return native.permit(native.COOKIE_PERMISSION)
    case 'open-app':
      await native.showWindow()
      return null
    case 'allow-libraries':
      await native.showWindow({ section: 'clients' })
      return null
  }
}

answer((msg, sender) => handle(msg as Request, sender))

/** 一括保存の文。1 行目に保存した数、2 行目にそのほかを書く。 */
function bulkText(n: { saved: number; duplicate: number; failed: number }, where: string, s: Settings): string {
  const lines: string[] = []
  if (n.saved) lines.push(where ? `${n.saved} 件の画像を「${where}」に保存しました` : `${n.saved} 件の画像を保存しました`)
  if (n.duplicate)
    lines.push(
      s.duplicate === 'skip'
        ? `${n.duplicate} 件はすでに存在するためスキップしました`
        : s.tags.length
          ? `${n.duplicate} 件は既存の項目にタグを追加しました`
          : `${n.duplicate} 件はすでに存在します`,
    )
  if (n.failed) lines.push(`${n.failed} 件の保存に失敗しました`)
  const [first, ...rest] = lines
  return rest.length ? `${first}\n${rest.join('。')}` : (first ?? '')
}

/** 一括保存。取得は待ち行列の同時数に合わせて進め、1 件ごとに画面へ知らせる。終わったら件数を 1 回だけ知らせる。 */
async function saveAll(port: browser.runtime.Port, { items, place }: Extract<BulkRequest, { type: 'start' }>, signal: AbortSignal) {
  const post = (e: BulkEvent) => {
    try {
      port.postMessage(e)
    } catch {}
  }
  const s = await loadSettings()
  const tab = port.sender?.tab
  const page: Page = { tabId: tab?.id, frameId: port.sender?.frameId ?? 0, url: tab?.url, title: tab?.title }
  const n = { saved: 0, duplicate: 0, failed: 0 }
  const name = pageName(page, 'image')
  let next = 0
  const worker = async () => {
    for (let index = next++; index < items.length && !signal.aborted; index = next++) {
      const it = items[index]
      if (!it) continue
      try {
        const job: FileJob = { src: it.src, kind: 'image', page, place, tags: s.tags, name, signal }
        const got = await importFile({ ...job, duplicate: s.duplicate })
        const state = got.duplicate && s.duplicate !== 'both' ? 'duplicate' : 'saved'
        n[state]++
        post({ type: 'item', index, state })
      } catch {
        if (signal.aborted) return
        n.failed++
        post({ type: 'item', index, state: 'failed' })
      }
    }
  }
  if (place.library) {
    await Promise.all(Array.from({ length: Math.min(TOTAL, items.length) }, worker))
  } else {
    await native.notice('error', '保存先が選択されていません')
  }
  post({ type: 'done' })
  if (n.saved) void remember(place).catch(() => {})
  if (n.saved || n.duplicate || n.failed)
    await native.notice(n.saved || n.duplicate ? 'info' : 'error', bulkText(n, await labelOf(place), s))
}

browser.runtime.onConnect.addListener((port) => {
  if (port.name !== BULK_PORT) return
  let running: AbortController | undefined
  port.onDisconnect.addListener(() => running?.abort())
  port.onMessage.addListener((m: object) => {
    const msg = m as BulkRequest
    if (msg.type === 'cancel') {
      running?.abort()
      return
    }
    if (running) return
    const ctl = new AbortController()
    running = ctl
    void saveAll(port, msg, ctl.signal).finally(() => {
      if (running === ctl) running = undefined
    })
  })
})

async function toggleReader(tabId: number) {
  await askTab(page(tabId), { type: 'reader' }).catch(() => {
    throw new Error('このページはリーダー表示にできません')
  })
}

const page = (tabId: number): Page => ({ tabId, frameId: 0 })

browser.commands.onCommand.addListener((name, tab) => {
  if (name === 'toggle-reader' && tab?.id !== undefined) void toggleReader(tab.id).catch(() => {})
})

function createMenus() {
  void browser.contextMenus.removeAll().then(() => {
    browser.contextMenus.create({ id: 'save-media', title: 'Patchouli に保存', contexts: ['image', 'audio', 'video'] })
    browser.contextMenus.create({ id: 'save-link', title: 'リンクを Patchouli に保存', contexts: ['link'] })
  })
}

/**
 * 入れる前から開いていたタブに content script を読み込む。Chrome は入れたときも更新したときも開いているタブに読み込まず、
 * 更新すると前の版を残す。前の版は帯を出せても保存を送れないので、読み込んだものが止めて引き継ぐ。
 */
async function injectOpenTabs() {
  const tabs = await browser.tabs.query({})
  await Promise.all(
    tabs
      .filter((t) => t.id !== undefined && !t.discarded)
      .map((t) =>
        browser.scripting.executeScript({ target: { tabId: t.id as number }, files: ['content.js'] }).catch(() => {}),
      ),
  )
}

browser.runtime.onInstalled.addListener(createMenus)
browser.runtime.onInstalled.addListener(() => void injectOpenTabs())
browser.runtime.onStartup.addListener(createMenus)

browser.contextMenus.onClicked.addListener(async (info, tab) => {
  const s = await loadSettings()
  const page: Page = { tabId: tab?.id, frameId: info.frameId, url: info.pageUrl ?? tab?.url, title: tab?.title }
  const job = (item: SaveItem): ItemJob => ({ type: 'item', item, page, place: placeFor(s, item.kind), tags: s.tags })
  if (info.menuItemId === 'save-media' && info.srcUrl) {
    const kind = info.mediaType === 'audio' || info.mediaType === 'video' ? info.mediaType : 'image'
    const src = (await askTab(page, { type: 'source', src: info.srcUrl }).catch(() => null)) || info.srcUrl
    void saveOne(job({ kind, src }), s)
  } else if (info.menuItemId === 'save-link' && info.linkUrl) {
    void saveOne(job({ kind: 'url', url: info.linkUrl, title: info.linkText }), s)
  }
})
