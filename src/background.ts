import { displayName, safeName } from './background/files.ts'
import { type Item, Streaming, importFile } from './background/import.ts'
import * as native from './background/native.ts'
import { type Page, askTab } from './background/tab.ts'
import { type Broadcast, type Request, type SaveItem, answer, imageToken } from './lib/messages.ts'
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
import { load as loadSettings, save as saveSettings } from './lib/settings.ts'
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

type Job = ItemJob | MarkdownJob

const hostOf = (url: string | undefined) => {
  try {
    return url ? new URL(url).host : ''
  } catch {
    return ''
  }
}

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
  for (const id of new Set([s.place, ...s.targets].filter((p) => p.folder).map((p) => p.library))) {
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
  const k = known(s.place)
  const placeLabel = k ? placeName(k.lib, k.f, s.place) : s.placeLabel
  if (changed || placeLabel !== s.placeLabel) await saveSettings({ targets, placeLabel })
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
async function clipMarkdown(job: MarkdownJob, name: string, signal: AbortSignal | undefined): Promise<Item> {
  const { page, place, tags } = job
  const got = await askTab(page, { type: 'extract' }).catch(() => {
    throw new Error('このページの本文は抽出できません')
  })
  const modes = (await loadSettings()).clipMedia
  let body = got.markdown
  for (const [i, m] of got.media.entries()) {
    let embed = m.html
    if (modes[m.kind] === 'download') {
      try {
        const it = await importFile({ src: m.src, kind: m.kind, page, place, tags: [], fallback: m.alt || name, signal })
        embed = `![${escapeAlt(it.name)}](patchouli:${it.id})`
      } catch {
        signal?.throwIfAborted()
        embed = m.kind === 'image' ? `![${escapeAlt(m.alt)}](<${m.src}>)` : m.html
      }
    }
    body = body.replaceAll(imageToken(i), embed)
  }
  const url = cleanUrl(page.url)
  return native.call<Item>('notes.create', {
    name: safeName(got.title) || name,
    body,
    ...(url && { url }),
    ...placeParams(place),
    tags,
  })
}

function nameOf(job: Job): string {
  if (job.type === 'markdown') return safeName(job.page.title ?? '') || hostOf(job.page.url) || 'ノート'
  const { item } = job
  if (item.kind === 'url') return (item.title && item.title.length <= 100 && safeName(item.title)) || hostOf(item.url) || item.url
  return displayName(item.src, safeName(item.alt || job.page.title || '') || item.kind)
}

function addLink(url: string, title: string | undefined, page: Page, place: Place, tags: string[]): Promise<Item> {
  const name = title && title.length <= 100 ? safeName(title) : ''
  const pageUrl = cleanUrl(page.url)
  return native.call<Item>('items.addLink', {
    url: cleanUrl(url),
    ...(pageUrl && { page: pageUrl }),
    ...(name && { name }),
    ...placeParams(place),
    tags,
  })
}

/** 保存した項目。stream は配信形式の音声・動画の代わりに、ページの URL を保存したもの。 */
interface Saved {
  item: Item
  stream?: boolean
}

async function save(job: Job, name: string, signal: AbortSignal | undefined): Promise<Saved> {
  if (job.type === 'markdown') return { item: await clipMarkdown(job, name, signal) }
  const { item, page, place, tags } = job
  if (item.kind === 'url') return { item: await addLink(item.url, item.title, page, place, tags) }
  try {
    const fallback = item.alt || page.title || item.kind
    return { item: await importFile({ src: item.src, kind: item.kind, page, place, tags, fallback, signal }) }
  } catch (e) {
    if (!(e instanceof Streaming) || !page.url) throw e
    return { item: await addLink(page.url, page.title, page, place, tags), stream: true }
  }
}

/** 保存して、結果をコアの Popup で知らせる。signal で中止したときは知らせない。 */
async function run(job: Job, signal?: AbortSignal): Promise<boolean> {
  const name = nameOf(job)
  try {
    if (!job.place.library) throw new Error('既定の保存先が選択されていません')
    const { item: it, stream } = await save(job, name, signal)
    const where = await labelOf(job.place)
    const what = job.type === 'markdown' ? `ノート「${it.name}」` : `「${it.name}」`
    await native.notice(
      'info',
      stream ? streamText(name, where) : where ? `${what}を「${where}」に保存しました` : `${what}を保存しました`,
    )
    return true
  } catch (e) {
    if (!signal?.aborted) await native.notice('error', failureText(name, e))
    return false
  }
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
      const { place, tags } = msg
      if (msg.mode === 'markdown') void run({ type: 'markdown', page, place, tags })
      else if (tab.url) void run({ type: 'item', item: { kind: 'url', url: tab.url, title: tab.title }, page, place, tags })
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
      return run({ type: 'item', item: msg.item, page, place: msg.target ?? s.place, tags: s.tags })
    }
    case 'reader':
      await toggleReader(msg.tabId)
      return null
    case 'open-app':
      await native.call('window.show')
      return null
    case 'allow-libraries':
      await native.call('window.show', { section: 'clients' })
      return null
  }
}

answer((msg, sender) => handle(msg as Request, sender))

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

browser.runtime.onInstalled.addListener(createMenus)
browser.runtime.onStartup.addListener(createMenus)

browser.contextMenus.onClicked.addListener(async (info, tab) => {
  const s = await loadSettings()
  const page: Page = { tabId: tab?.id, frameId: info.frameId, url: info.pageUrl ?? tab?.url, title: tab?.title }
  if (info.menuItemId === 'save-media' && info.srcUrl) {
    const kind = info.mediaType === 'audio' || info.mediaType === 'video' ? info.mediaType : 'image'
    const src = (await askTab(page, { type: 'source', src: info.srcUrl }).catch(() => null)) || info.srcUrl
    void run({ type: 'item', item: { kind, src }, page, place: s.place, tags: s.tags })
  } else if (info.menuItemId === 'save-link' && info.linkUrl) {
    void run({ type: 'item', item: { kind: 'url', url: info.linkUrl, title: info.linkText }, page, place: s.place, tags: s.tags })
  }
})
