type Tab = browser.tabs.Tab
type PartitionKey = browser.cookies.PartitionKey

/** Firefox のコンテナとプライベート、Chrome のシークレットのタブ。通常の Cookie を使うバックグラウンドの取得では、タブと同じにならない。 */
export const isIsolated = (tab: Tab | undefined) =>
  !!tab && (tab.incognito || (tab.cookieStoreId !== undefined && tab.cookieStoreId !== 'firefox-default'))

async function storeOf(tab: Tab): Promise<string | undefined> {
  if (tab.cookieStoreId) return tab.cookieStoreId
  const stores = await browser.cookies.getAllCookieStores()
  return stores.find((s) => tab.id !== undefined && s.tabIds.includes(tab.id))?.id
}

type Cookies = typeof browser.cookies & {
  getPartitionKey?: (details: { tabId?: number; frameId?: number }) => Promise<{ partitionKey?: PartitionKey }>
}

/**
 * ページのフレームの Cookie のパーティション。Firefox はトップレベルの URL からサイトを決める。
 * Chrome は topLevelSite にサイトを求めるので、フレームから引ける 132 以降だけ使う。
 */
async function partitionOf(tab: Tab, frameId: number): Promise<PartitionKey | undefined> {
  if (__BROWSER__ === 'firefox') return tab.url && /^https?:/i.test(tab.url) ? { topLevelSite: tab.url } : undefined
  const cookies = browser.cookies as Cookies
  if (!cookies.getPartitionKey || tab.id === undefined) return undefined
  const got = await cookies.getPartitionKey({ tabId: tab.id, frameId }).catch(() => undefined)
  return got?.partitionKey?.topLevelSite ? got.partitionKey : undefined
}

/**
 * タブと同じ Cookie ストアから、ファイルの URL に送る Cookie を集める。
 * partitionKey を渡すと Firefox はそのパーティションのものだけを返すので、パーティションのないものと分けて引き、重なりを除く。
 * 拡張機能には保存しない。
 */
export async function cookieFor(url: string, tab: Tab | undefined, frameId = 0): Promise<string | undefined> {
  if (!(await browser.permissions.contains({ permissions: ['cookies'] }))) return undefined
  const storeId = tab ? await storeOf(tab).catch(() => undefined) : undefined
  const partitionKey = tab ? await partitionOf(tab, frameId) : undefined
  const [plain, parted] = await Promise.all([
    browser.cookies.getAll({ url, ...(storeId && { storeId }) }).catch(() => []),
    partitionKey ? browser.cookies.getAll({ url, ...(storeId && { storeId }), partitionKey }).catch(() => []) : [],
  ])
  const seen = new Set<string>()
  const list = [...plain, ...parted].filter((c) => {
    const key = [c.name, c.domain, c.path, c.partitionKey?.topLevelSite ?? ''].join('\0')
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
  list.sort((a, b) => b.path.length - a.path.length)
  return list.length ? list.map((c) => `${c.name}=${c.value}`).join('; ') : undefined
}
