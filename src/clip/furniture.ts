/*
 * Defuddle にはページの複製をわたすので、複製にはレイアウトがなく、非表示や画像の大きさを判定できない。
 * 実際の表示を見て本文ではないものを見分け、複製から先に取り除く。サイトごとの決め打ちはしない。
 */

/** ページの文字のうち、これより多くを含む要素は本文かもしれないので取り除かない。 */
const MAX_SHARE = 0.2
/** これ以下の画像はアイコンとみなす。 */
const ICON = 32
/** 丸く切り抜かれた、これ以下の画像はユーザーアイコンとみなす。 */
const AVATAR = 96
/** ボタンの中のアイコンの上限。これより大きい画像が入ったボタンは、画像を拡大するものとして残す。 */
const CONTROL_ICON = 48
/** 遅延読み込みの前の画像は、これ以下の大きさに見える。実際の大きさが分からないので本文として扱う。 */
const UNKNOWN_SIZE = 2
/** ボタンの周りの、数字だけの囲みの文字数の上限。 */
const WIDGET_TEXT = 200

const TEXT_BLOCK = 'p, li, td, th, h1, h2, h3, h4, h5, h6, blockquote, figcaption'
const CONTROL = 'button, [role="button"], a'
const CONTENT = 'video, audio, canvas, iframe, pre, table, math'
const LETTER = /\p{L}/u
/** 表示されなくても本文に要るもの。 */
const UNRENDERED = new Set(['source', 'track', 'area', 'map', 'noscript', 'template'])

const textLength = (el: Element) => el.textContent?.length ?? 0

function isRound(el: Element, view: Window, size: number) {
  const radius = view.getComputedStyle(el).borderTopLeftRadius
  const value = Number.parseFloat(radius)
  return radius.endsWith('%') ? value >= 50 : value >= size / 2
}

function isIcon(el: Element, view: Window) {
  const { width, height } = el.getBoundingClientRect()
  if (width <= UNKNOWN_SIZE || height <= UNKNOWN_SIZE || width > AVATAR || height > AVATAR) return false
  if (width <= ICON && height <= ICON) return true
  const size = Math.min(width, height)
  return isRound(el, view, size) || (!!el.parentElement && isRound(el.parentElement, view, size))
}

/** 文の中の絵文字などは本文の一部。 */
const inText = (el: Element) => LETTER.test(el.closest(TEXT_BLOCK)?.textContent ?? '')

function holdsContent(el: Element) {
  if (el.matches(CONTENT) || el.querySelector(CONTENT)) return true
  return [...el.querySelectorAll('img, svg')].some((m) => {
    const { width, height } = m.getBoundingClientRect()
    if (m.tagName === 'IMG' && (width <= UNKNOWN_SIZE || height <= UNKNOWN_SIZE)) return true
    return width > CONTROL_ICON || height > CONTROL_ICON
  })
}

function labelOutsideControls(el: Element) {
  const copy = el.cloneNode(true) as Element
  for (const c of copy.querySelectorAll(CONTROL)) c.remove()
  return copy.textContent ?? ''
}

/** ボタンと、その横のいいね数のような、文字のない囲みをまとめて返す。 */
function widgetOf(control: Element, body: Element): Element | undefined {
  if (holdsContent(control)) return undefined
  const isLink = control.tagName === 'A'
  if (isLink && (!control.querySelector('img, svg') || LETTER.test(control.textContent ?? ''))) return undefined
  let top = control
  for (let p = control.parentElement; p && p !== body; p = p.parentElement) {
    if (p.matches('td, th') || textLength(p) > WIDGET_TEXT || holdsContent(p)) break
    if (LETTER.test(labelOutsideControls(p))) break
    top = p
  }
  return top
}

function isFurniture(el: Element, view: Window) {
  const tag = el.tagName.toLowerCase()
  if (tag === 'img' || tag === 'svg') {
    if (isIcon(el, view) && !inText(el)) return true
  }
  const { display, position } = view.getComputedStyle(el)
  if (position === 'fixed' || position === 'sticky') return true
  if (display !== 'none' || UNRENDERED.has(tag)) return false
  return !(tag === 'math' || el.querySelector('math, .katex-mathml'))
}

/** ページを複製し、表示を見て本文ではないと分かるものを取り除いて返す。ページ自体は変更しない。 */
export function copyWithoutFurniture(doc: Document): Document {
  const copy = doc.cloneNode(true) as Document
  const view = doc.defaultView
  if (!view || !doc.body || !copy.body) return copy
  const live = [...doc.body.querySelectorAll('*')]
  const mirror = [...copy.body.querySelectorAll('*')]
  const limit = textLength(doc.body) * MAX_SHARE
  const out = new Set<Element>()
  for (const el of live) {
    if (textLength(el) <= limit && isFurniture(el, view)) out.add(el)
    if (el.matches(CONTROL)) {
      const widget = widgetOf(el, doc.body)
      if (widget) out.add(widget)
    }
  }
  live.forEach((el, i) => {
    if (out.has(el)) mirror[i]?.remove()
  })
  return copy
}
