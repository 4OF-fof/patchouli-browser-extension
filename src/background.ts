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
  errorText,
  imageToken,
} from './lib/messages.ts'
import { type Group, type Place, type Places, type Project, type Ref, describe, exists, placeName, placeParams } from './lib/places.ts'
import { load as loadSettings, save as saveSettings, watch as watchSettings } from './lib/settings.ts'

/** data: と blob: のファイルをページで取得するときの上限。 */
const BROWSER_LIMIT = 64 * 1024 * 1024
/** 再試行できるように覚えておく保存の件数。 */
const MAX_JOBS = 20

interface Item {
  id: string
  name: string
  project: Ref | null
  group: Ref | null
  tags: string[]
}

interface Page {
  tabId?: number
  frameId?: number
  url?: string
  title?: string
}

type Show = (t: Omit<Toast, 'key'>) => Promise<void>

const saved = (it: Item): Pick<Toast, 'id' | 'name' | 'place' | 'tags'> => ({
  id: it.id,
  name: it.name,
  place: { project: it.project?.id ?? null, group: it.group?.id ?? null },
  tags: it.tags,
})

const jobs = new Map<string, () => Promise<boolean>>()
let seq = 0

/** 保存を始めたタブにトーストを出しながら保存する。失敗したときに再試行できるよう、保存の手順を覚えておく。 */
function start(tabId: number | undefined, run: (show: Show) => Promise<boolean>): Promise<boolean> {
  const key = `${Date.now().toString(36)}-${(seq++).toString(36)}`
  const show: Show = (t) =>
    tabId === undefined
      ? Promise.resolve()
      : askTab({ tabId, frameId: 0 }, { type: 'toast', toast: { key, ...t } }).then(
          () => {},
          () => {},
        )
  const job = () => run(show)
  jobs.set(key, job)
  for (const k of jobs.keys()) {
    if (jobs.size <= MAX_JOBS) break
    jobs.delete(k)
  }
  return job()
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
  try {
    return (await browser.tabs.sendMessage(tabId, msg, { frameId })) as T
  } catch {
    // 拡張機能を入れる前から開いていたページには、まだ読み込まれていない
    await browser.scripting.executeScript({ target: { tabId, frameIds: [frameId] }, files: ['content.js'] })
    return (await browser.tabs.sendMessage(tabId, msg, { frameId })) as T
  }
}

/** 設定で許可したときだけ、ダウンロード先のサイトの Cookie を Patchouli にわたす。 */
async function cookieFor(src: string): Promise<string | undefined> {
  if (!(await loadSettings()).sendCookies) return undefined
  if (!(await browser.permissions.contains({ permissions: ['cookies'] }))) return undefined
  const list = await browser.cookies.getAll({ url: src })
  return list.length ? list.map((c) => `${c.name}=${c.value}`).join('; ') : undefined
}

/** http と https は Patchouli がダウンロードする。data: と blob: はページの中でしか読めないので、ページで取得してわたす。 */
async function importFile(src: string, page: Page, place: Place, tags: string[], fallback: string): Promise<Item> {
  if (/^https?:/i.test(src)) {
    const referer = page.url && /^https?:/i.test(page.url) ? page.url : undefined
    const cookie = await cookieFor(src)
    const it = await native.call<Item>('items.importUrl', {
      url: src,
      ...placeParams(place),
      tags,
      ...(referer && { referer }),
      ...(cookie && { cookie }),
    })
    if (page.url) await native.call('items.update', { id: it.id, url: page.url }).catch(() => {})
    return it
  }
  const got: Fetched =
    page.tabId === undefined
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

async function saveLink(show: Show, url: string, title: string | undefined, place: Place, tags: string[]) {
  const name = title && title.length <= 100 ? safeName(title) : ''
  const label = name || hostOf(url) || url
  await show({ state: 'saving', kind: 'url', name: label })
  try {
    const it = await native.call<Item>('items.addLink', { url, ...(name && { name }), ...placeParams(place), tags })
    await show({ state: 'saved', kind: 'url', ...saved(it) })
    return true
  } catch (e) {
    await show({ state: 'failed', kind: 'url', name: label, error: errorText(e) })
    return false
  }
}

function saveItem(item: SaveItem, page: Page, place: Place, tags: string[]): Promise<boolean> {
  if (item.kind === 'url') return start(page.tabId, (show) => saveLink(show, item.url, item.title, place, tags))
  return start(page.tabId, async (show) => {
    const fallback = item.alt || page.title || item.kind
    const name = displayName(item.src, safeName(fallback) || item.kind)
    const thumb = item.kind === 'image' && /^https?:/i.test(item.src) ? item.src : undefined
    await show({ state: 'saving', kind: item.kind, name, thumb })
    try {
      const it = await importFile(item.src, page, place, tags, fallback)
      await show({ state: 'saved', kind: item.kind, thumb, ...saved(it) })
      return true
    } catch (e) {
      await show({ state: 'failed', kind: item.kind, name, thumb, error: errorText(e) })
      return false
    }
  })
}

const escapeAlt = (s: string) => s.replace(/[[\]\\]/g, '\\$&')

function clipMarkdown(tab: browser.tabs.Tab, place: Place, tags: string[]): Promise<boolean> {
  return start(tab.id, async (show) => {
    const page: Page = { tabId: tab.id, frameId: 0, url: tab.url, title: tab.title }
    const name = safeName(tab.title ?? '') || hostOf(tab.url) || 'ノート'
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
            const it = await importFile(m.src, page, place, [], m.alt || name)
            attached.push(it.id)
            embed = `![[${it.name}]]`
          } catch {
            embed = m.kind === 'image' ? `![${escapeAlt(m.alt)}](<${m.src}>)` : m.html
          }
        }
        body = body.replaceAll(imageToken(i), embed)
      }
      const note = await native.call<Item>('notes.create', {
        name: safeName(got.title) || name,
        body,
        ...(tab.url && { url: tab.url }),
        ...placeParams(place),
        tags,
      })
      await show({ state: 'saved', kind: 'note', ...saved(note), attached })
      return true
    } catch (e) {
      await show({ state: 'failed', kind: 'note', name, error: errorText(e) })
      return false
    }
  })
}

async function refreshTargets(lib: Places) {
  const s = await loadSettings()
  let changed = false
  const targets = s.targets.map((t) => {
    if (!exists(lib, t)) return t
    const d = describe(lib, t)
    if (d.name === t.name && d.sub === t.sub && d.icon === t.icon) return t
    changed = true
    return { ...t, ...d }
  })
  const placeLabel = exists(lib, s.place) ? placeName(lib, s.place) : s.placeLabel
  if (changed || placeLabel !== s.placeLabel) await saveSettings({ targets, placeLabel })
}

async function places(): Promise<Places> {
  const [p, t] = await Promise.all([
    native.call<{ projects: Project[]; groups: Group[] }>('projects.list'),
    native.call<{ tag: string }[]>('tags.list'),
  ])
  const lib: Places = { projects: p.projects, groups: p.groups, tags: t.map((x) => x.tag) }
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
      if (msg.mode === 'url') {
        if (tab.url) void start(tab.id, (show) => saveLink(show, tab.url ?? '', tab.title, msg.place, msg.tags))
      } else {
        void clipMarkdown(tab, msg.place, msg.tags)
      }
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
      return saveItem(msg.item, page, msg.target ?? s.place, s.tags)
    }
    case 'reader':
      await toggleReader(msg.tabId)
      return null
    case 'open-app':
      await native.call('app.show', msg.id ? { id: msg.id } : {})
      return null
    case 'retry':
      void jobs.get(msg.key)?.()
      return null
    case 'move':
      for (const id of msg.ids) await native.call('items.move', { id, ...placeParams(msg.place) })
      return null
    case 'tag':
      await native.call('items.update', { id: msg.id, [msg.on ? 'addTags' : 'removeTags']: [msg.tag] })
      return null
  }
}

browser.runtime.onMessage.addListener((msg: unknown, sender) => handle(msg as Request, sender))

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
    void saveItem({ kind, src: info.srcUrl }, page, s.place, s.tags)
  } else if (info.menuItemId === 'save-link' && info.linkUrl) {
    void saveItem({ kind: 'url', url: info.linkUrl, title: info.linkText }, page, s.place, s.tags)
  }
})
