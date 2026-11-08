import { createMarkdownContent } from 'defuddle/full'
import { readable } from '../clip/extract.ts'
import { h, icon, replace } from '../lib/dom.ts'
import { root } from './root.ts'

let open: (() => void) | undefined

/** ページの本文だけを、Defuddle を通して読みやすく表示する。もう一度呼ぶと閉じる。 */
export function toggleReader() {
  if (open) {
    open()
    return
  }
  const { title, body, url } = readable(document)
  for (const el of body.querySelectorAll('script, style, iframe, object, embed, form')) el.remove()
  for (const el of body.querySelectorAll('*')) {
    for (const a of [...el.attributes]) if (/^on/i.test(a.name) || a.name === 'style') el.removeAttribute(a.name)
  }
  for (const a of body.querySelectorAll('a[href]')) {
    a.setAttribute('target', '_blank')
    a.setAttribute('rel', 'noopener noreferrer')
  }

  let markdown: string | undefined
  const content = h('div', { class: 'reader-content' })
  const article = h('article', { class: 'reader-article' }, h('h1', { class: 'reader-title' }, title), content)
  const showRendered = () => replace(content, ...[...body.cloneNode(true).childNodes])
  const showMarkdown = () => {
    markdown ??= createMarkdownContent(body.innerHTML, url)
    replace(content, h('pre', { class: 'reader-md' }, markdown))
  }

  const tabs = (['表示', 'Markdown'] as const).map((label, i) => {
    const b = h('button', { type: 'button', class: 'reader-tab', role: 'radio', 'aria-checked': String(i === 0) }, label)
    b.addEventListener('click', () => {
      for (const t of tabs) t.setAttribute('aria-checked', String(t === b))
      if (i === 0) showRendered()
      else showMarkdown()
    })
    return b
  })
  const closeBtn = h('button', { type: 'button', class: 'reader-close', 'aria-label': 'リーダー表示を閉じる' }, icon('x', 18))
  const overlay = h(
    'div',
    { class: 'reader', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
    h(
      'header',
      { class: 'reader-bar' },
      h('span', { class: 'reader-host' }, location.host),
      h('div', { class: 'reader-tabs', role: 'radiogroup', 'aria-label': '表示形式' }, tabs),
      closeBtn,
    ),
    h('div', { class: 'reader-scroll' }, article),
  )

  const overflow = document.documentElement.style.overflow
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      close()
    }
  }
  const close = () => {
    overlay.remove()
    document.documentElement.style.overflow = overflow
    removeEventListener('keydown', onKey, true)
    open = undefined
  }
  closeBtn.addEventListener('click', close)
  addEventListener('keydown', onKey, true)
  document.documentElement.style.overflow = 'hidden'
  showRendered()
  root().append(overlay)
  closeBtn.focus()
  open = close
}
