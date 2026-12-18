import { h, icon, replace } from '../lib/dom.ts'
import { type Request, type SaveItem, ask } from '../lib/messages.ts'
import { type Place, iconOfPlace } from '../lib/places.ts'
import { type Settings, type Target, isHidden } from '../lib/settings.ts'
import { sourceOf } from '../lib/source.ts'
import { isOurs, root } from './root.ts'

type Kind = 'image' | 'url'

/** ドロップしてから帯を閉じるまで。保存の結果は Patchouli が知らせる。 */
const SAVING_FOR = 900

const kindOf = (item: SaveItem): Kind => (item.kind === 'url' ? 'url' : 'image')

/** ページの画像のドラッグ。Firefox は独自の形式を、Chrome は画像のファイルを、リンクや HTML と一緒に渡す。 */
const isImageDrag = (types: readonly string[]) =>
  types.includes('application/x-moz-nativeimage') ||
  types.includes('application/x-moz-file-promise-url') ||
  (types.includes('Files') && (types.includes('text/uri-list') || types.includes('text/html')))

function fromElement(e: DragEvent): SaveItem | null {
  const el = e.composedPath().find((n): n is Element => n instanceof Element)
  if (!el) return null
  if (el instanceof HTMLImageElement) {
    const src = sourceOf(el)
    if (src) return { kind: 'image', src, alt: el.alt }
  }
  const a = el.closest<HTMLAnchorElement>('a[href]')
  if (a && /^https?:/i.test(a.href)) return { kind: 'url', url: a.href, title: a.textContent?.trim() || a.title }
  return null
}

/** ほかのタブやウィンドウからドラッグしてきたもの。 */
function fromTransfer(dt: DataTransfer): SaveItem | null {
  const types = [...dt.types]
  if (isImageDrag(types)) {
    const src = dt.getData('application/x-moz-file-promise-url')
    if (/^https?:/i.test(src)) return { kind: 'image', src }
    const img = new DOMParser().parseFromString(dt.getData('text/html'), 'text/html').querySelector('img')
    const raw = img?.getAttribute('src')
    if (raw && /^(https?|data):/i.test(raw)) return { kind: 'image', src: raw, alt: img?.getAttribute('alt') ?? '' }
  }
  const moz = dt.getData('text/x-moz-url').split('\n')
  const uri =
    moz[0] ||
    dt
      .getData('text/uri-list')
      .split(/\r?\n/)
      .find((l) => l && !l.startsWith('#')) ||
    ''
  if (/^https?:/i.test(uri)) return { kind: 'url', url: uri, title: moz[1] }
  return null
}

function dragKind(dt: DataTransfer | null): Kind | null {
  if (!dt) return null
  const types = [...dt.types]
  if (isImageDrag(types)) return 'image'
  if (types.includes('Files')) return null
  if (types.includes('text/x-moz-url') || types.includes('text/uri-list')) return 'url'
  return null
}

/** 画像やリンクをドラッグしているあいだ、ページの右端に保存先の帯を出す。 */
export function setupBand(get: () => Settings, signal: AbortSignal) {
  let band: HTMLElement | undefined
  let dragging: SaveItem | null = null
  let hideTimer: ReturnType<typeof setTimeout> | undefined

  const hide = () => {
    clearTimeout(hideTimer)
    hideTimer = undefined
    band?.remove()
    band = undefined
  }

  const idle = (z: HTMLElement, target: Target | null, kind: Kind) => {
    if (target) {
      replace(
        z,
        icon(iconOfPlace(target), 20, { stroke: 1.5 }),
        h('div', { class: 'zone-name' }, target.name),
        target.sub && h('div', { class: 'zone-sub' }, target.sub),
      )
    } else {
      replace(
        z,
        icon('drop', 28, { stroke: 1.5 }),
        h('div', { class: 'zone-name zone-name-main' }, 'ここにドロップ'),
        h('div', { class: 'zone-sub' }, kind === 'image' ? '画像として保存' : 'URL として保存'),
      )
    }
  }

  const zone = (target: Target | null, kind: Kind) => {
    const z = h('div', { class: `zone ${target ? 'zone-target' : 'zone-main'}` })
    idle(z, target, kind)
    const hot = (on: boolean) => z.classList.toggle('hot', on)
    z.addEventListener('dragenter', (e) => {
      e.preventDefault()
      hot(true)
    })
    z.addEventListener('dragover', (e) => {
      e.preventDefault()
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'
      hot(true)
    })
    z.addEventListener('dragleave', (e) => {
      if (!z.contains(e.relatedTarget as Node | null)) hot(false)
    })
    z.addEventListener('drop', (e) => {
      e.preventDefault()
      e.stopPropagation()
      const item = dragging ?? (e.dataTransfer ? fromTransfer(e.dataTransfer) : null)
      dragging = null
      if (!item) {
        hide()
        return
      }
      z.classList.add('saving')
      replace(
        z,
        icon('spinner', target ? 20 : 24, { stroke: 1.5 }),
        h('div', { class: 'zone-name' }, '保存しています'),
      )
      const place: Place | undefined = target ? { library: target.library, folder: target.folder } : undefined
      const req: Request = { type: 'save', item, target: place }
      ask(req).catch(() => {})
      clearTimeout(hideTimer)
      hideTimer = setTimeout(hide, SAVING_FOR)
    })
    return z
  }

  const show = (kind: Kind) => {
    if (band || !get().band || isHidden(get().hiddenSites, location.hostname)) return
    band = h(
      'aside',
      { class: 'band', 'aria-label': 'Patchouli に保存' },
      h('div', { class: 'band-title' }, 'Patchouli'),
      zone(null, kind),
      get().targets.map((t) => zone(t, kind)),
    )
    root().append(band)
  }

  const saving = () => hideTimer !== undefined

  addEventListener(
    'dragstart',
    (e) => {
      dragging = fromElement(e)
      if (dragging) show(kindOf(dragging))
    },
    { capture: true, signal },
  )
  addEventListener(
    'dragend',
    () => {
      dragging = null
      if (!saving()) hide()
    },
    { capture: true, signal },
  )
  document.addEventListener(
    'dragenter',
    (e) => {
      if (band) return
      const kind = dragging ? kindOf(dragging) : dragKind(e.dataTransfer)
      if (kind) show(kind)
    },
    { capture: true, signal },
  )
  document.addEventListener(
    'dragleave',
    (e) => {
      if (e.relatedTarget || saving()) return
      const out = e.clientX <= 0 || e.clientY <= 0 || e.clientX >= innerWidth || e.clientY >= innerHeight
      if (out) hide()
    },
    { capture: true, signal },
  )
  addEventListener(
    'drop',
    (e) => {
      if (e.target instanceof Element && isOurs(e.target)) return
      dragging = null
      hide()
    },
    { capture: true, signal },
  )
}
