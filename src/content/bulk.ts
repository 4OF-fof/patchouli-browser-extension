import { h, icon, replace } from '../lib/dom.ts'
import { BULK_PORT, type BulkEvent, type BulkRequest } from '../lib/messages.ts'
import { type Place, iconOfPlace } from '../lib/places.ts'
import { type Settings, placeFor, placeLabelFor } from '../lib/settings.ts'
import { largestImage } from '../lib/source.ts'
import { Catalog, openPicker } from './picker.ts'
import { root } from './root.ts'

interface Found {
  src: string
  alt: string
  /** 幅と高さ。分からなければ 0 */
  w: number
  h: number
  host: string
  format: string
  selected: boolean
  state?: Extract<BulkEvent, { type: 'item' }>['state']
  tile?: HTMLButtonElement
}

/** 絞り込みの条件。新しく現れた形式とドメインは表示するよう、外したものを覚える。 */
interface Filter {
  minWidth: number
  offFormats: string[]
  offHosts: string[]
}

/** 絞り込みの条件をサイト（ホスト）ごとに覚える storage のキー。 */
const FILTERS = 'bulkFilters'
const MAX_SITES = 200
/** 幅か高さがこれより小さい画像（アイコン・計測用の画像）は並べない。 */
const MIN_SIDE = 24
const FORMATS = ['JPEG', 'PNG', 'WebP', 'GIF', 'SVG', 'AVIF', 'BMP', 'ICO']
const OTHER = 'その他'
const EXT: Record<string, string> = {
  jpg: 'JPEG',
  jpeg: 'JPEG',
  jpe: 'JPEG',
  jfif: 'JPEG',
  pjpeg: 'JPEG',
  png: 'PNG',
  apng: 'PNG',
  webp: 'WebP',
  gif: 'GIF',
  svg: 'SVG',
  'svg+xml': 'SVG',
  avif: 'AVIF',
  bmp: 'BMP',
  ico: 'ICO',
  'x-icon': 'ICO',
  'vnd.microsoft.icon': 'ICO',
}

/** URL の拡張子（なければ format などの引数）から形式を決める。 */
function formatOf(url: string): string {
  const data = /^data:image\/([a-z0-9.+-]+)/i.exec(url)?.[1]
  if (data) return EXT[data.toLowerCase()] ?? OTHER
  try {
    const u = new URL(url)
    const ext = /\.([a-z0-9]+)$/i.exec(u.pathname)?.[1]?.toLowerCase() ?? ''
    const q = (u.searchParams.get('format') ?? u.searchParams.get('fm') ?? '').toLowerCase()
    return EXT[ext] ?? EXT[q] ?? OTHER
  } catch {
    return OTHER
  }
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname || location.hostname
  } catch {
    return location.hostname
  }
}

/** ページの画像。<picture> と srcset は保存するときと同じく最大の候補を選び、同じ URL は 1 つにする。 */
function collect(): Found[] {
  const seen = new Map<string, Found>()
  for (const img of document.images) {
    const { url, w: described } = largestImage(img)
    if (!url || !/^(https?|data|blob):/i.test(url) || seen.has(url)) continue
    const nw = img.naturalWidth
    const nh = img.naturalHeight
    let w = 0
    let hh = 0
    if (nw && nh) {
      if ((img.currentSrc || img.src) === url) {
        w = nw
        hh = nh
      } else if (described) {
        w = described
        hh = Math.round((described * nh) / nw)
      }
    }
    if (w && hh && (w < MIN_SIDE || hh < MIN_SIDE)) continue
    seen.set(url, { src: url, alt: img.alt, w, h: hh, host: hostOf(url), format: formatOf(url), selected: true })
  }
  return [...seen.values()]
}

const texts = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])

type Stored = Record<string, Filter & { at: number }>

async function loadFilter(site: string): Promise<Filter> {
  const all = (await browser.storage.local.get(FILTERS))[FILTERS] as Stored | undefined
  const f = all?.[site]
  return { minWidth: Math.max(0, Number(f?.minWidth) || 0), offFormats: texts(f?.offFormats), offHosts: texts(f?.offHosts) }
}

async function saveFilter(site: string, f: Filter) {
  const all = { ...((await browser.storage.local.get(FILTERS))[FILTERS] as Stored | undefined) }
  all[site] = { ...f, at: Date.now() }
  const keep = Object.entries(all)
    .sort((a, b) => b[1].at - a[1].at)
    .slice(0, MAX_SITES)
  await browser.storage.local.set({ [FILTERS]: Object.fromEntries(keep) })
}

/** 出てくる数の多い順に並べた値。order があればその順に並べる。 */
function valuesOf(found: Found[], key: 'format' | 'host', order?: string[]): string[] {
  const count = new Map<string, number>()
  for (const f of found) count.set(f[key], (count.get(f[key]) ?? 0) + 1)
  const list = [...count.keys()]
  if (order) return list.sort((a, b) => order.indexOf(a) - order.indexOf(b))
  return list.sort((a, b) => (count.get(b) ?? 0) - (count.get(a) ?? 0) || a.localeCompare(b))
}

let closeOpen: (() => void) | undefined

/** ページの上に全面で重ね、ページの画像を格子で並べる。大きさ・形式・ドメインで絞り、選んだものを保存する。 */
export async function openBulk(get: () => Settings, signal: AbortSignal) {
  if (closeOpen) return
  const site = location.hostname
  const filter = await loadFilter(site).catch((): Filter => ({ minWidth: 0, offFormats: [], offHosts: [] }))
  if (closeOpen || signal.aborted) return
  const found = collect()
  const catalog = new Catalog()
  let place: Place = placeFor(get(), 'image')
  let port: browser.runtime.Port | undefined
  let batch: Found[] = []
  let saving = false
  let done = 0
  let closePicker: (() => void) | undefined
  let persistTimer: ReturnType<typeof setTimeout> | undefined

  const count = h('span', { class: 'bk-n', role: 'status' })
  const allBtn = h('button', { type: 'button', class: 'text-btn' })
  const placeIcon = h('span', { class: 'select-icon' }, icon(iconOfPlace(place), 14, { stroke: 2 }))
  const placeValue = h('span', { class: 'select-value' }, placeLabelFor(get(), 'image') || '保存先を選択')
  const placeBtn = h(
    'button',
    { type: 'button', class: 'select bk-place', 'aria-haspopup': 'dialog', 'aria-label': '保存先' },
    placeIcon,
    placeValue,
    icon('chevronDown', 14, { stroke: 2 }),
  )
  const saveBtn = h('button', { type: 'button', class: 'btn btn-primary' })
  const closeBtn = h('button', { type: 'button', class: 'icon-btn', 'aria-label': '閉じる', title: '閉じる（Esc）' }, icon('x', 18))

  const width = h('input', {
    type: 'number',
    class: 'field bk-width',
    id: 'bk-width',
    min: '0',
    step: '100',
    inputmode: 'numeric',
    value: filter.minWidth ? String(filter.minWidth) : '',
  })
  const toggles = (values: string[], off: string[]) =>
    values.map((v) => {
      const b = h('button', { type: 'button', class: 'tg', 'aria-pressed': String(!off.includes(v)) }, v)
      b.addEventListener('click', () => {
        const at = off.indexOf(v)
        if (at >= 0) off.splice(at, 1)
        else off.push(v)
        b.setAttribute('aria-pressed', String(at >= 0))
        refresh()
        persist()
      })
      return b
    })
  const formats = valuesOf(found, 'format', [...FORMATS, OTHER])
  const hosts = valuesOf(found, 'host')
  const filters = h(
    'div',
    { class: 'bk-f' },
    h('span', { class: 'bk-g' }, h('label', { class: 'lbl', for: 'bk-width' }, '幅'), width, h('span', { class: 'lbl' }, 'px 以上')),
    formats.length > 1 && h('span', { class: 'bk-g', role: 'group', 'aria-label': '形式' }, toggles(formats, filter.offFormats)),
    hosts.length > 1 &&
      h('span', { class: 'bk-g', role: 'group', 'aria-label': 'ドメイン' }, icon('globe', 14), toggles(hosts, filter.offHosts)),
  )
  const grid = h('div', { class: 'bk-grid' })
  const overlay = h(
    'div',
    { class: 'bk', role: 'dialog', 'aria-modal': 'true', 'aria-label': '画像をまとめて保存', tabindex: '-1' },
    h('header', { class: 'bk-top' }, count, allBtn, placeBtn, saveBtn, closeBtn),
    filters,
    h('div', { class: 'bk-scroll' }, grid),
  )

  const passes = (f: Found) =>
    (!filter.minWidth || !f.w || f.w >= filter.minWidth) &&
    !filter.offFormats.includes(f.format) &&
    !filter.offHosts.includes(f.host)
  const shown = () => found.filter(passes)

  const persist = () => {
    clearTimeout(persistTimer)
    persistTimer = setTimeout(() => {
      persistTimer = undefined
      void saveFilter(site, filter).catch(() => {})
    }, 300)
  }

  const paint = (f: Found) => {
    const t = f.tile
    if (!t) return
    t.setAttribute('aria-pressed', String(f.selected))
    if (f.state) t.dataset.state = f.state
    else delete t.dataset.state
    const mark = t.querySelector('.tl-c')
    if (mark) replace(mark, icon(f.state === 'failed' ? 'x' : 'check', 12, { stroke: 2.5 }))
  }

  const sizeText = (f: Found) => (f.w && f.h ? `${f.w}×${f.h}` : '')

  const tileOf = (f: Found) => {
    const img = h('img', { src: f.src, alt: f.alt, loading: 'lazy', decoding: 'async', draggable: 'false' })
    const size = h('span', { class: 'tl-s', hidden: !f.w }, sizeText(f))
    const tile = h('button', { type: 'button', class: 'tl', title: f.alt || undefined }, img, h('span', { class: 'tl-c' }), size)
    img.addEventListener('load', () => {
      if (!img.naturalWidth || (img.naturalWidth === f.w && img.naturalHeight === f.h)) return
      f.w = img.naturalWidth
      f.h = img.naturalHeight
      size.textContent = sizeText(f)
      size.hidden = false
      if (filter.minWidth) refresh()
    })
    img.addEventListener('error', () => img.replaceWith(h('span', { class: 'tl-x' }, icon('broken', 22))))
    tile.addEventListener('click', () => {
      if (saving) return
      f.selected = !f.selected
      paint(f)
      counts()
    })
    f.tile = tile
    paint(f)
    return tile
  }

  const counts = () => {
    const vis = shown()
    const k = vis.filter((f) => f.selected).length
    allBtn.hidden = saving || !vis.length
    if (saving) {
      count.textContent = `${done} / ${batch.length} 件を保存しています`
      saveBtn.textContent = '中止'
      saveBtn.className = 'btn'
      saveBtn.disabled = false
      return
    }
    count.textContent = `${vis.length} 件中 ${k} 件を選択`
    allBtn.textContent = k === vis.length ? '選択を解除' : 'すべて選択'
    saveBtn.textContent = `${k} 件を保存`
    saveBtn.className = 'btn btn-primary'
    saveBtn.disabled = !k || !place.library
  }

  const empty = h('div', { class: 'bk-empty' })
  function refresh() {
    let any = false
    for (const f of found) {
      const ok = passes(f)
      if (f.tile) f.tile.hidden = !ok
      any ||= ok
    }
    empty.hidden = any
    empty.textContent = found.length ? '一致する画像がありません' : 'このページに画像がありません'
    counts()
  }

  /** すべて保存できたら閉じる。失敗したものは選んだまま残し、もう一度保存できるようにする。 */
  const finishRun = () => {
    saving = false
    overlay.classList.remove('busy')
    if (batch.every((f) => f.state === 'saved' || f.state === 'duplicate')) {
      close()
      return
    }
    counts()
  }

  const onEvent = (e: BulkEvent) => {
    if (e.type === 'done') {
      finishRun()
      return
    }
    const f = batch[e.index]
    if (!f) return
    done++
    f.state = e.state
    if (e.state !== 'failed') f.selected = false
    paint(f)
    counts()
  }

  const connect = () => {
    const p = browser.runtime.connect({ name: BULK_PORT })
    p.onMessage.addListener((m: object) => onEvent(m as BulkEvent))
    p.onDisconnect.addListener(() => {
      port = undefined
      if (saving) finishRun()
    })
    return p
  }

  const start = () => {
    const targets = shown().filter((f) => f.selected)
    if (!targets.length || !place.library) return
    port ??= connect()
    batch = targets
    done = 0
    for (const f of targets) {
      f.state = undefined
      paint(f)
    }
    saving = true
    overlay.classList.add('busy')
    counts()
    port.postMessage({ type: 'start', items: targets.map((f) => ({ src: f.src, alt: f.alt })), place } satisfies BulkRequest)
  }

  const overflow = document.documentElement.style.overflow
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || closePicker || e.isComposing) return
    e.preventDefault()
    e.stopPropagation()
    close()
  }
  function close() {
    if (persistTimer) {
      clearTimeout(persistTimer)
      void saveFilter(site, filter).catch(() => {})
    }
    closePicker?.()
    port?.disconnect()
    port = undefined
    overlay.remove()
    document.documentElement.style.overflow = overflow
    removeEventListener('keydown', onKey, true)
    signal.removeEventListener('abort', close)
    closeOpen = undefined
  }

  width.addEventListener('input', () => {
    filter.minWidth = Math.max(0, Math.floor(Number(width.value) || 0))
    refresh()
    persist()
  })
  allBtn.addEventListener('click', () => {
    const vis = shown()
    const all = vis.every((f) => f.selected)
    for (const f of vis) {
      f.selected = !all
      paint(f)
    }
    counts()
  })
  placeBtn.addEventListener('click', () => {
    closePicker?.()
    closePicker = openPicker({
      catalog,
      anchor: placeBtn,
      current: place,
      onPick: (p) => {
        place = p
        replace(placeIcon, icon(iconOfPlace(p), 14, { stroke: 2 }))
        void catalog.label(p).then((label) => {
          if (label && place === p) placeValue.textContent = label
        })
        counts()
      },
      onClose: () => {
        closePicker = undefined
      },
    })
  })
  saveBtn.addEventListener('click', () => {
    if (saving) port?.postMessage({ type: 'cancel' } satisfies BulkRequest)
    else start()
  })
  closeBtn.addEventListener('click', close)
  for (const t of ['keydown', 'keyup', 'keypress']) overlay.addEventListener(t, (e) => e.stopPropagation())

  grid.append(...found.map(tileOf), empty)
  refresh()
  closeOpen = close
  addEventListener('keydown', onKey, true)
  signal.addEventListener('abort', close, { once: true })
  document.documentElement.style.overflow = 'hidden'
  root().append(overlay)
  closeBtn.focus()
}
