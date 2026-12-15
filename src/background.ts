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
  type Toast,
  answer,
  errorText,
  imageToken,
  received,
} from './lib/messages.ts'
import { type Folder, type Place, type Places, describe, exists, placeName, placeParams } from './lib/places.ts'
import { load as loadSettings, save as saveSettings, watch as watchSettings } from './lib/settings.ts'

/** ブラウザでファイルを取得するときの上限。中身をメッセージで Patchouli にわたすので、大きいものは取らない。 */
const BROWSER_LIMIT = 64 * 1024 * 1024
/** 再試行できるように覚えておく保存の件数。 */
const MAX_JOBS = 20
const JOBS = 'jobs'

interface Item {
  id: string
  name: string
  /** フォルダの ID。ライブラリの直下なら null */
  folder: string | null
  tags: string[]
}

interface Page {
  tabId?: number
  frameId?: number
  url?: string
  title?: string
}

interface Dest {
  place: Place
  /** 同じ名前の削除済みを、完全に削除してから保存する */
  purge?: boolean
}

interface ItemJob extends Dest {
  type: 'item'
  item: SaveItem
  page: Page
  tags: string[]
}

interface MarkdownJob extends Dest {
  type: 'markdown'
  page: Page
  tags: string[]
}

/** 保存するものと保存先。Chrome は使っていないあいだバックグラウンドを止めて変数を捨てるので、再試行に使うものは storage.session に覚えておく。 */
type Job = ItemJob | MarkdownJob

type Show = (t: Omit<Toast, 'key'>) => Promise<void>

const saved = (it: Item): Pick<Toast, 'id' | 'link' | 'name' | 'place' | 'tags'> => ({
  id: it.id,
  link: native.itemLink(it.id),
  name: it.name,
  place: { folder: it.folder },
  tags: it.tags,
})

const failed = (e: unknown): Pick<Toast, 'state' | 'error' | 'trashed'> => ({
  state: 'failed',
  error: errorText(e),
  trashed: e instanceof native.Trashed,
})

const destParams = (d: Dest) => ({ ...placeParams(d.place), ...(d.purge && { purgeTrashed: true }) })

let remembering = Promise.resolve()

function remember(key: string, job: Job) {
  remembering = remembering
    .then(async () => {
      const got = await browser.storage.session.get(JOBS)
      const jobs: [string, Job][] = [...((got[JOBS] as [string, Job][] | undefined) ?? []), [key, job]]
      await browser.storage.session.set({ [JOBS]: jobs.slice(-MAX_JOBS) })
    })
    .catch(() => {})
}

async function remembered(key: string): Promise<Job | undefined> {
  await remembering
  const got = await browser.storage.session.get(JOBS)
  return (got[JOBS] as [string, Job][] | undefined)?.find(([k]) => k === key)?.[1]
}

/** 保存を始めたタブにトーストを出しながら保存する。 */
function run(key: string, job: Job): Promise<boolean> {
  const tabId = job.page.tabId
  const show: Show = (t) =>
    tabId === undefined
      ? Promise.resolve()
      : askTab({ tabId, frameId: 0 }, { type: 'toast', toast: { key, ...t } }).then(
          () => {},
          () => {},
        )
  return job.type === 'item' ? saveItem(show, job) : clipMarkdown(show, job)
}

function start(job: Job): Promise<boolean> {
  const key = crypto.randomUUID()
  remember(key, job)
  return run(key, job)
}

native.onStatus((status) => {
  const msg: Broadcast = { type: 'status-changed', status }
  browser.runtime.sendMessage(msg).catch(() => {})
})

let chosenLibrary: string | undefined
void loadSettings().then((s) => {
  chosenLibrary ??= s.library
})
watchSettings((s) => {
  if (chosenLibrary === s.library) return
  chosenLibrary = s.library
  native.reconnect()
})

const hostOf = (url: string | undefined) => {
  try {
    return url ? new URL(url).host : ''
  } catch {
    return ''
  }
}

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
async function importFile(src: string, page: Page, dest: Dest, tags: string[], fallback: string): Promise<Item> {
  const web = /^https?:/i.test(src)
  const referer = page.url && /^https?:/i.test(page.url) ? page.url : undefined
  const s = await loadSettings()
  if (web && s.fetchWith === 'patchouli') {
    const cookie = await cookieFor(src, s.sendCookies)
    const it = await native.call<Item>('items.importUrl', {
      url: src,
      ...destParams(dest),
      tags,
      ...(referer && { referer }),
      ...(cookie && { cookie }),
    })
    if (page.url) await native.call('items.update', { ids: [it.id], url: page.url }).catch(() => {})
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
    ...destParams(dest),
    tags,
    ...(page.url && { url: page.url }),
  })
}

async function saveLink(show: Show, url: string, title: string | undefined, dest: Dest, tags: string[]) {
  const name = title && title.length <= 100 ? safeName(title) : ''
  const label = name || hostOf(url) || url
  await show({ state: 'saving', kind: 'url', name: label })
  try {
    const it = await native.call<Item>('items.addLink', { url, ...(name && { name }), ...destParams(dest), tags })
    await show({ state: 'saved', kind: 'url', ...saved(it) })
    return true
  } catch (e) {
    await show({ kind: 'url', name: label, ...failed(e) })
    return false
  }
}

async function saveItem(show: Show, job: ItemJob): Promise<boolean> {
  const { item, page, tags } = job
  if (item.kind === 'url') return saveLink(show, item.url, item.title, job, tags)
  const fallback = item.alt || page.title || item.kind
  const name = displayName(item.src, safeName(fallback) || item.kind)
  const thumb = item.kind === 'image' && /^https?:/i.test(item.src) ? item.src : undefined
  await show({ state: 'saving', kind: item.kind, name, thumb })
  try {
    const it = await importFile(item.src, page, job, tags, fallback)
    await show({ state: 'saved', kind: item.kind, thumb, ...saved(it) })
    return true
  } catch (e) {
    await show({ kind: item.kind, name, thumb, ...failed(e) })
    return false
  }
}

const escapeAlt = (s: string) => s.replace(/[[\]\\]/g, '\\$&')

async function clipMarkdown(show: Show, job: MarkdownJob): Promise<boolean> {
  const { page, place, tags } = job
  const name = safeName(page.title ?? '') || hostOf(page.url) || 'ノート'
  await show({ state: 'saving', kind: 'note', name })
  try {
    const got = await askTab<Extracted>(page, { type: 'extract' }).catch(() => {
      throw new Error('このページの本文は抽出できません')
    })
    const modes = (await loadSettings()).clipMedia
    let body = got.markdown
    const attached: string[] = []
    const downloads = got.media.filter((m) => modes[m.kind] === 'download')
    let done = 0
    for (const [i, m] of got.media.entries()) {
      let embed = m.html
      if (modes[m.kind] === 'download') {
        await show({ state: 'saving', kind: 'note', name, done: done++, total: downloads.length })
        try {
          const it = await importFile(m.src, page, { place }, [], m.alt || name)
          attached.push(it.id)
          embed = `![${escapeAlt(it.name)}](patchouli:${it.id})`
        } catch {
          embed = m.kind === 'image' ? `![${escapeAlt(m.alt)}](<${m.src}>)` : m.html
        }
      }
      body = body.replaceAll(imageToken(i), embed)
    }
    const note = await native.call<Item>('notes.create', {
      name: safeName(got.title) || name,
      body,
      ...(page.url && { url: page.url }),
      ...destParams(job),
      tags,
    })
    await show({ state: 'saved', kind: 'note', ...saved(note), attached })
    return true
  } catch (e) {
    await show({ kind: 'note', name, ...failed(e) })
    return false
  }
}

async function refreshTargets(lib: Places) {
  const s = await loadSettings()
  let changed = false
  const targets = s.targets.map((t) => {
    if (!exists(lib, t)) return t
    const d = describe(lib, t)
    if (d.name === t.name && d.sub === t.sub) return t
    changed = true
    return { ...t, ...d }
  })
  const placeLabel = exists(lib, s.place) ? placeName(lib, s.place) : s.placeLabel
  if (changed || placeLabel !== s.placeLabel) await saveSettings({ targets, placeLabel })
}

async function places(): Promise<Places> {
  const [f, t] = await Promise.all([
    native.call<{ folders: Folder[] }>('folders.list'),
    native.call<{ tag: string }[]>('tags.list'),
  ])
  const lib: Places = { folders: f.folders, tags: t.map((x) => x.tag) }
  void refreshTargets(lib)
  return lib
}

async function handle(msg: Request, sender: browser.runtime.MessageSender): Promise<unknown> {
  switch (msg.type) {
    case 'status':
      native.open().catch(() => {})
      return native.current()
    case 'places':
      return places()
    case 'library': {
      try {
        const info = await native.call<{ name?: string | null }>('library.info')
        return { name: info.name ?? null }
      } catch (e) {
        return { name: null, error: errorText(e) }
      }
    }
    case 'libraries':
      return native.call('libraries.list')
    case 'clip': {
      const tab = await browser.tabs.get(msg.tabId)
      const page: Page = { tabId: tab.id, frameId: 0, url: tab.url, title: tab.title }
      const { place, tags } = msg
      if (msg.mode === 'markdown') void start({ type: 'markdown', page, place, tags })
      else if (tab.url) void start({ type: 'item', item: { kind: 'url', url: tab.url, title: tab.title }, page, place, tags })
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
      return start({ type: 'item', item: msg.item, page, place: msg.target ?? s.place, tags: s.tags })
    }
    case 'reader':
      await toggleReader(msg.tabId)
      return null
    case 'open-app':
      await native.call('window.show')
      return null
    case 'open-item':
      if (sender.tab?.id !== undefined && /^voile(-debug)?:/.test(msg.link))
        await browser.tabs.update(sender.tab.id, { url: msg.link })
      return null
    case 'retry': {
      const job = await remembered(msg.key)
      if (job) void run(msg.key, { ...job, purge: msg.purge })
      return null
    }
    case 'move':
      await native.call('items.move', { ids: msg.ids, ...placeParams(msg.place) })
      return null
    case 'tag':
      await native.call('items.update', { ids: [msg.id], [msg.on ? 'addTags' : 'removeTags']: [msg.tag] })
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
    void start({ type: 'item', item: { kind, src: info.srcUrl }, page, place: s.place, tags: s.tags })
  } else if (info.menuItemId === 'save-link' && info.linkUrl) {
    void start({ type: 'item', item: { kind: 'url', url: info.linkUrl, title: info.linkText }, page, place: s.place, tags: s.tags })
  }
})
