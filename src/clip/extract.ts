/*
 * ページから本文を抜き出して Markdown にする。抽出と変換は Defuddle に任せる。
 * Defuddle はわたした文書から script を消すので、ページを書き換えないよう複製をわたす。
 */
import Defuddle, { createMarkdownContent } from 'defuddle/full'
import { type Extracted, type MediaKind, imageToken } from '../lib/messages.ts'
import { copyWithoutFurniture } from './furniture.ts'

export interface Readable {
  title: string
  /** 本文の HTML。画像などの URL は絶対 URL にしてある */
  body: HTMLElement
  url: string
}

function absolute(src: string, base: string): string {
  try {
    return new URL(src, base).href
  } catch {
    return ''
  }
}

const KINDS: Record<string, MediaKind> = { IMG: 'image', VIDEO: 'video', AUDIO: 'audio' }

/** Defuddle で本文を抜き出す。リーダー表示と Markdown の保存で共通に使う。 */
export function readable(doc: Document): Readable {
  const url = doc.location.href
  const result = new Defuddle(copyWithoutFurniture(doc), { url }).parse()
  const body = new DOMParser().parseFromString(result.content, 'text/html').body
  for (const el of body.querySelectorAll('[src]')) {
    const src = absolute(el.getAttribute('src') ?? '', url)
    if (src) el.setAttribute('src', src)
  }
  for (const a of body.querySelectorAll('a[href]')) {
    const href = absolute(a.getAttribute('href') ?? '', url)
    if (href) a.setAttribute('href', href)
  }
  return { title: result.title || doc.title, body, url }
}

const mediaSrc = (el: Element) => el.getAttribute('src') || el.querySelector('source[src]')?.getAttribute('src') || ''

export function extract(doc: Document): Extracted {
  const { title, body, url } = readable(doc)
  const media: Extracted['media'] = []
  const index = new Map<string, number>()
  for (const el of [...body.querySelectorAll('img, video, audio')]) {
    const kind = KINDS[el.tagName] ?? 'image'
    const src = mediaSrc(el)
    if (!/^(https?|data|blob):/i.test(src)) {
      el.remove()
      continue
    }
    let i = index.get(src)
    if (i === undefined) {
      i = media.length
      media.push({ kind, src, alt: (el.getAttribute('alt') ?? el.getAttribute('title') ?? '').trim(), html: el.outerHTML })
      index.set(src, i)
    }
    const p = body.ownerDocument.createElement('p')
    p.textContent = imageToken(i)
    el.replaceWith(p)
  }
  return { title, markdown: createMarkdownContent(body.innerHTML, url), media }
}
