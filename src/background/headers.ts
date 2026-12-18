/** ブラウザがページから取得するときと同じ Referer と Accept を作り、拡張機能の取得に付ける。 */

function parse(url: string | undefined): URL | undefined {
  if (!url) return undefined
  try {
    const u = new URL(url)
    return u.protocol === 'http:' || u.protocol === 'https:' ? u : undefined
  } catch {
    return undefined
  }
}

/** Referer に入れられる形のページの URL（フラグメントとユーザー名・パスワードを除いたもの）。 */
export function fullReferer(page: string | undefined): string | undefined {
  const u = parse(page)
  if (!u) return undefined
  u.hash = ''
  u.username = ''
  u.password = ''
  return u.href
}

/** 既定の strict-origin-when-cross-origin で、ページからファイルを取得するときにブラウザが送る Referer。 */
export function refererFor(page: string | undefined, file: string): string | undefined {
  const from = parse(page)
  const to = parse(file)
  if (!from || !to) return undefined
  if (from.protocol === 'https:' && to.protocol === 'http:') return undefined
  return from.origin === to.origin ? fullReferer(page) : `${from.origin}/`
}

const majorOf = (pattern: RegExp) => Number(pattern.exec(navigator.userAgent)?.[1] ?? 0)

/** このブラウザが <img> の取得に付ける Accept。 */
export const IMAGE_ACCEPT =
  __BROWSER__ === 'chrome'
    ? majorOf(/Chrome\/(\d+)/) >= 155
      ? 'image/jxl,image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8'
      : 'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8'
    : majorOf(/Firefox\/(\d+)/) >= 158
      ? 'image/avif,image/jxl,image/webp,image/png,image/svg+xml,image/*;q=0.8,*/*;q=0.5'
      : 'image/avif,image/webp,image/png,image/svg+xml,image/*;q=0.8,*/*;q=0.5'

const dnr = browser.declarativeNetRequest
/** 消し損ねた規則は、これだけたてば消す。 */
const STALE = 10 * 60 * 1000
/** 拡張機能の取得の始まり。Chrome は拡張機能の ID、Firefox は moz-extension の UUID になる。 */
const SELF = new URL(browser.runtime.getURL('/')).hostname
/** 前のバックグラウンドが取得の途中で止まると、規則が残る。片付け終えるまで新しい規則を足さない。 */
const rulesReady = dnr
  .getSessionRules()
  .then((rules) => dnr.updateSessionRules({ removeRuleIds: rules.map((r) => r.id) }))
  .catch(() => {})
let nextRule = 1
const locks = new Map<string, Promise<unknown>>()

/** 同じ URL の取得は、規則が重ならないよう 1 本ずつ順に行う。 */
async function serial<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const run = (locks.get(key) ?? Promise.resolve()).then(fn)
  const tail = run.catch(() => {})
  locks.set(key, tail)
  try {
    return await run
  } finally {
    if (locks.get(key) === tail) locks.delete(key)
  }
}

/**
 * 拡張機能の fetch は Referer を決められないので、ヘッダーを受け取るまでのあいだだけ規則で付け替える。
 * 規則は拡張機能自身がタブの外で行う同じ URL の XHR と fetch にだけ当てる。
 */
export function withReferer<T>(url: string, referer: string | undefined, fn: () => Promise<T>): Promise<T> {
  if (!referer) return fn()
  return serial(url, async () => {
    await rulesReady
    const id = nextRule++
    await dnr.updateSessionRules({
      addRules: [
        {
          id,
          action: { type: 'modifyHeaders', requestHeaders: [{ header: 'referer', operation: 'set', value: referer }] },
          condition: {
            // urlFilter で意味を持つ文字は、どの文字にも合う * に置き換える
            urlFilter: `|${url.replace(/[*^|]/g, '*')}|`,
            resourceTypes: ['xmlhttprequest'],
            tabIds: [browser.tabs.TAB_ID_NONE],
            initiatorDomains: [SELF],
          },
        },
      ],
    })
    const remove = () => dnr.updateSessionRules({ removeRuleIds: [id] })
    const stale = setTimeout(() => void remove().catch(() => {}), STALE)
    try {
      return await fn()
    } finally {
      await remove().then(
        () => clearTimeout(stale),
        () => {},
      )
    }
  })
}
