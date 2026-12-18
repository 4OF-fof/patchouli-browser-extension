/*
 * 保存する URL から追跡用の引数を除く。署名付きの URL が壊れるので、ファイルを取得する URL には使わない。
 * 一覧は Firefox がページを開くときに除くもの（Remote Settings の main/query-stripping の stripList と allowList）を写し、
 * utm_ で始まるものを接頭辞でまとめて除く。
 */

const STRIP = new Set([
  'gclid', 'dclid', 'msclkid', '_openstat', 'yclid', 'wickedid', 'twclid', '_hsenc', '__hssc', '__hstc', '__hsfp',
  'hsctatracking', 'wbraid', 'gbraid', 'ysclid', 'mc_eid', 'oly_anon_id', 'oly_enc_id', '__s', 'vero_id', 'mkt_tok',
  'fbclid',
])

/** STRIP を除かないサイト（とそのサブドメイン） */
const ALLOW = ['googleadservices.com']

const within = (host: string, site: string) => host === site || host.endsWith(`.${site}`)

function decodeKey(raw: string): string {
  try {
    return decodeURIComponent(raw.replace(/\+/g, ' ')).toLowerCase()
  } catch {
    return raw.toLowerCase()
  }
}

/** 追跡用の引数と extra を除いた URL。除くものがなければそのまま返し、ほかの引数の書き方は変えない。 */
export function withoutTracking(url: string, extra: string[] = []): string {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return url
  }
  if ((u.protocol !== 'http:' && u.protocol !== 'https:') || u.search.length < 2) return url
  const listed = !ALLOW.some((s) => within(u.hostname, s))
  const own = new Set(extra.map((x) => x.trim().toLowerCase()).filter(Boolean))
  const drop = (pair: string) => {
    const key = decodeKey(pair.split('=', 1)[0] ?? '')
    return key.startsWith('utm_') || (listed && STRIP.has(key)) || own.has(key)
  }
  const pairs = u.search.slice(1).split('&')
  const kept = pairs.filter((p) => !drop(p))
  if (kept.length === pairs.length) return url
  u.search = kept.filter(Boolean).join('&')
  return u.href
}

/** extra は利用者が設定で足した引数 */
export const cleanUrl = (url: string | undefined, extra?: string[]) => (url ? withoutTracking(url, extra) : undefined)
