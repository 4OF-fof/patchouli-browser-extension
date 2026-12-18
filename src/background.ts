import { displayName, fileName, safeName } from './background/files.ts'
import * as native from './background/native.ts'
import { fetchData } from './lib/fetch.ts'
import {
  type Broadcast,
  type Extracted,
  type Fetched,
  type Request,
  type SaveItem,
  type TabRequest,
  answer,
  errorText,
  imageToken,
  received,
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
import { load as loadSettings, save as saveSettings } from './lib/settings.ts'

/** ブラウザでファイルを取得するときの上限。中身をメッセージで Patchouli にわたすので、大きいものは取らない。 */
const BROWSER_LIMIT = 64 * 1024 * 1024

interface Item {
  id: string
  name: string
}

interface Page {
  tabId?: number
  frameId?: number
  url?: string
  title?: string
}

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

async function askTab<T>(page: Page, msg: TabRequest): Promise<T> {
  const tabId = page.tabId
  if (tabId === undefined) throw new Error('ページが見つかりません')
  const frameId = page.frameId ?? 0
  let reply: unknown
  try {
    reply = await browser.tabs.sendMessage(tabId, msg, { frameId })
  } catch {
    // 拡張機能を入れる前から開いていたページには、まだ読み込まれていない
    await browser.scripting.executeScript({ target: { tabId, frameIds: [frameId] }, files: ['content.js'] })
    reply = await browser.tabs.sendMessage(tabId, msg, { frameId })
  }
  return received<T>(reply)
}

/** 設定で許可したときだけ、ダウンロード先のサイトの Cookie を Patchouli にわたす。 */
async function cookieFor(src: string, send: boolean): Promise<string | undefined> {
  if (!send) return undefined
  if (!(await browser.permissions.contains({ permissions: ['cookies'] }))) return undefined
  const list = await browser.cookies.getAll({ url: src })
  return list.length ? list.map((c) => `${c.name}=${c.value}`).join('; ') : undefined
}

const dnr = browser.declarativeNetRequest
/** 前のバックグラウンドが取得の途中で止まると、Referer の規則が残る。片付け終えるまで新しい規則を足さない。 */
const rulesReady = dnr
  .getSessionRules()
  .then((rules) => dnr.updateSessionRules({ removeRuleIds: rules.map((r) => r.id) }))
  .catch(() => {})
let nextRule = 1

/** ブラウザの通信で取得する。拡張機能の fetch は Referer を決められないので、取得のあいだだけ規則でページの URL に付け替える。 */
async function fetchInBrowser(src: string, referer: string | undefined): Promise<Fetched> {
  if (!referer) return fetchData(src, BROWSER_LIMIT)
  await rulesReady
  const id = nextRule++
  await dnr.updateSessionRules({
    addRules: [
      {
        id,
        action: { type: 'modifyHeaders', requestHeaders: [{ header: 'referer', operation: 'set', value: referer }] },
        // urlFilter で意味を持つ文字は、どの文字にも合う * に置き換える
        condition: { urlFilter: `|${src.replace(/[*^|]/g, '*')}|`, tabIds: [browser.tabs.TAB_ID_NONE] },
      },
    ],
  })
  try {
    return await fetchData(src, BROWSER_LIMIT)
  } finally {
    await dnr.updateSessionRules({ removeRuleIds: [id] }).catch(() => {})
  }
}

/**
 * http と https は、設定に従ってブラウザか Patchouli が取得する。
 * data: と blob: はページの中でしか読めないので、ページで取得してわたす。
 */
async function importFile(src: string, page: Page, place: Place, tags: string[], fallback: string): Promise<Item> {
  const web = /^https?:/i.test(src)
  const referer = page.url && /^https?:/i.test(page.url) ? page.url : undefined
  const s = await loadSettings()
  if (web && s.fetchWith === 'patchouli') {
    const cookie = await cookieFor(src, s.sendCookies)
    const it = await native.call<Item>('items.importUrl', {
      url: src,
      ...placeParams(place),
      tags,
      ...(referer && { referer }),
      ...(cookie && { cookie }),
    })
    if (page.url)
      await native.call('items.update', { library: place.library, ids: [it.id], url: page.url }).catch(() => {})
    return it
  }
  const got: Fetched = web
    ? await fetchInBrowser(src, referer)
    : page.tabId === undefined
      ? await fetchData(src, BROWSER_LIMIT)
      : await askTab<Fetched>(page, { type: 'fetch', url: src, limit: BROWSER_LIMIT }).catch((e) => ({
          error: errorText(e),
        }))
  if ('tooLarge' in got) throw new Error('ファイルが大きすぎるため保存できません')
  if ('error' in got) throw new Error(got.error)
  return native.call<Item>('items.importData', {
    name: fileName(src, got.mime, fallback),
    data: got.data,
    ...placeParams(place),
    tags,
    ...(page.url && { url: page.url }),
  })
}

const escapeAlt = (s: string) => s.replace(/[[\]\\]/g, '\\$&')

/** 本文を抜き出したノートを作る。取り込む設定の画像・動画・音声は素材として取り込み、ノートに埋め込む。 */
async function clipMarkdown(job: MarkdownJob, name: string): Promise<Item> {
  const { page, place, tags } = job
  const got = await askTab<Extracted>(page, { type: 'extract' }).catch(() => {
    throw new Error('このページの本文は抽出できません')
  })
  const modes = (await loadSettings()).clipMedia
  let body = got.markdown
  for (const [i, m] of got.media.entries()) {
    let embed = m.html
    if (modes[m.kind] === 'download') {
      try {
        const it = await importFile(m.src, page, place, [], m.alt || name)
        embed = `![${escapeAlt(it.name)}](patchouli:${it.id})`
      } catch {
        embed = m.kind === 'image' ? `![${escapeAlt(m.alt)}](<${m.src}>)` : m.html
      }
    }
    body = body.replaceAll(imageToken(i), embed)
  }
  return native.call<Item>('notes.create', {
    name: safeName(got.title) || name,
    body,
    ...(page.url && { url: page.url }),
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

function save(job: Job, name: string): Promise<Item> {
  if (job.type === 'markdown') return clipMarkdown(job, name)
  const { item, page, place, tags } = job
  if (item.kind === 'url') {
    const title = item.title && item.title.length <= 100 ? safeName(item.title) : ''
    return native.call<Item>('items.addLink', { url: item.url, ...(title && { name: title }), ...placeParams(place), tags })
  }
  return importFile(item.src, page, place, tags, item.alt || page.title || item.kind)
}

/** 保存して、結果をコアの Popup で知らせる。 */
async function run(job: Job): Promise<boolean> {
  const name = nameOf(job)
  try {
    if (!job.place.library) throw new Error('既定の保存先が選択されていません')
    const it = await save(job, name)
    const where = await labelOf(job.place)
    const what = job.type === 'markdown' ? `ノート「${it.name}」` : `「${it.name}」`
    await native.notice('info', where ? `${what}を「${where}」に保存しました` : `${what}を保存しました`)
    return true
  } catch (e) {
    await native.notice('error', `「${name}」の保存に失敗しました：${errorText(e)}`)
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
    void run({ type: 'item', item: { kind, src: info.srcUrl }, page, place: s.place, tags: s.tags })
  } else if (info.menuItemId === 'save-link' && info.linkUrl) {
    void run({ type: 'item', item: { kind: 'url', url: info.linkUrl, title: info.linkText }, page, place: s.place, tags: s.tags })
  }
})
