import type { Rule } from './settings.ts'

const covers = (rule: string, host: string) => {
  const r = rule.trim().toLowerCase()
  return r !== '' && (host === r || host.endsWith(`.${r}`))
}

/** 有効な規則のうち url に当たる最初のもので書き換えた URL。当たらないか変わらなければ undefined。 */
export function rewrite(url: string, rules: Rule[]): string | undefined {
  let host: string
  try {
    host = new URL(url).hostname.toLowerCase()
  } catch {
    return undefined
  }
  for (const r of rules) {
    if (!r.on || !r.find || !covers(r.host, host) || !url.includes(r.find)) continue
    const next = url.replace(r.find, () => r.replace)
    if (next !== url) return next
  }
  return undefined
}

/** パスの区切りと、クエリーとフラグメントの始まり、クエリーの引数の境目 */
const DELIMS = new Set(['/', '?', '&', '#'])
const delim = (c: string | undefined) => c !== undefined && DELIMS.has(c)

/** 絶対 URL に直した文字列。URL でなければ undefined */
export const normalizeUrl = (url: string) => {
  try {
    return new URL(url.trim()).href
  } catch {
    return undefined
  }
}

/**
 * 書き換える前と後の URL から規則を作る。違う部分だけではほかの URL にも当たりすぎるので、パスの区切りやクエリーの引数の境目まで広げ、
 * パスでは前後の / も含める。before の最初に当たる箇所が違う部分でなければ、当たるまで前の区切りへ広げる。
 */
export function ruleFromExample(before: string, after: string): Rule | undefined {
  const b = normalizeUrl(before)
  const a = normalizeUrl(after)
  if (!b || !a || b === a) return undefined
  const max = Math.min(b.length, a.length)
  let start = 0
  while (start < max && b[start] === a[start]) start++
  let tail = 0
  while (tail < max - start && b[b.length - 1 - tail] === a[a.length - 1 - tail]) tail++

  const endsAtDelim = () => delim(b[b.length - tail - 1]) && delim(a[a.length - tail - 1])
  while (start > 0 && !delim(b[start - 1])) start--
  while (tail > 0 && !delim(b[b.length - tail]) && !endsAtDelim()) tail--
  if (start > 0 && b[start - 1] === '/') start--
  if (tail > 0 && b[b.length - tail] === '/' && !endsAtDelim()) tail--

  const widen = () => {
    start--
    while (start > 0 && !delim(b[start - 1])) start--
    if (start > 0 && b[start - 1] === '/') start--
  }
  const host = new URL(b).hostname
  const rule = (): Rule => ({ on: true, host, find: b.slice(start, b.length - tail), replace: a.slice(start, a.length - tail) })
  if (start > 0 && ![...rule().find].some((c) => !delim(c))) widen()
  while (start > 0 && rewrite(b, [rule()]) !== a) widen()
  const r = rule()
  return r.find ? r : undefined
}
