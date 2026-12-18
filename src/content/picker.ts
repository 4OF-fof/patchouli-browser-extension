import { type IconName, h, icon, replace } from '../lib/dom.ts'
import { ask, errorText } from '../lib/messages.ts'
import { type Folder, type Library, type Place, type Places, foldersIn, placeName } from '../lib/places.ts'
import { root } from './root.ts'

/** 画面を開いているあいだ、許可されたライブラリと、ライブラリごとのフォルダ・タグを覚えておく。 */
export class Catalog {
  readonly libraries: Promise<Library[]> = ask({ type: 'libraries' })
  readonly recent: Promise<Place[]> = ask({ type: 'recent' }).catch(() => [])
  readonly #places = new Map<string, Promise<Places>>()

  constructor() {
    this.libraries.catch(() => {})
  }

  places(library: string): Promise<Places> {
    let p = this.#places.get(library)
    if (!p) {
      p = ask({ type: 'places', library })
      this.#places.set(library, p)
      p.catch(() => this.#places.delete(library))
    }
    return p
  }

  /** 「ライブラリ / フォルダ / …」の形の名前。引けなければ空。 */
  async label(p: Place): Promise<string> {
    const lib = (await this.libraries.catch(() => [])).find((l) => l.id === p.library)
    const folders = p.folder ? (await this.places(p.library).catch(() => undefined))?.folders : undefined
    return placeName(lib, folders, p)
  }

  /** ライブラリの直下にフォルダを作成する。 */
  async createFolder(library: string, name: string): Promise<Place> {
    const f = await ask({ type: 'create-folder', library, name })
    const cur = await this.places(library).catch(() => undefined)
    if (cur) this.#places.set(library, Promise.resolve({ ...cur, folders: [...cur.folders, f] }))
    return { library, folder: f.id }
  }
}

export interface PickerOptions {
  catalog: Catalog
  anchor: HTMLElement
  current: Place
  onPick: (p: Place) => void
  onClose?: () => void
}

interface Row {
  place?: Place
  /** 作成するフォルダの名前 */
  create?: string
  name: string
  sub: string
  icon: IconName
}

const GAP = 4
const EDGE = 8
const MAX_RECENT = 3
const MAX_ROWS = 200

/** 親から順に、名前の順でたどったフォルダ。 */
function walk(folders: Folder[], parent: string | null = null, depth = 0): Folder[] {
  if (depth > 64) return []
  return foldersIn(folders, parent).flatMap((f) => [f, ...walk(folders, f.id, depth + 1)])
}

/**
 * 保存先を選ぶ。上でライブラリを切り替え（許可が 1 つなら出さない）、その中のフォルダを文字で探す。
 * 最近使った保存先を上に置き、同じ名前のフォルダがなければ作成できる。↑↓ で移り、Enter で選び、Esc で閉じる。閉じる関数を返す。
 */
export function openPicker(o: PickerOptions): () => void {
  let library = o.current.library
  let libs: Library[] = []
  let loaded: { places: Places; recent: Place[] } | undefined
  let rows: Row[] = []
  let active = 0
  let seq = 0
  let closed = false

  const segs = h('div', { class: 'segs pk-segs', role: 'radiogroup', 'aria-label': 'ライブラリ', hidden: true })
  const input = h('input', {
    type: 'text',
    class: 'pk-input',
    placeholder: 'フォルダを検索',
    autocomplete: 'off',
    spellcheck: 'false',
    'aria-label': 'フォルダを検索',
    role: 'combobox',
    'aria-expanded': 'true',
    'aria-controls': 'pk-list',
  })
  const list = h('div', { class: 'pk-list', id: 'pk-list', role: 'listbox' })
  const panel = h(
    'div',
    { class: 'pk', role: 'dialog', 'aria-label': '保存先を選択' },
    segs,
    h('label', { class: 'pk-q' }, icon('search', 14, { stroke: 2 }), input),
    list,
  )
  const layer = h('div', { class: 'pk-layer' }, panel)

  const close = () => {
    if (closed) return
    closed = true
    layer.remove()
    o.onClose?.()
    o.anchor.focus()
  }
  const pick = (p: Place) => {
    close()
    o.onPick(p)
  }

  const position = () => {
    const a = o.anchor.getBoundingClientRect()
    const w = Math.min(Math.max(a.width, 280), innerWidth - EDGE * 2)
    panel.style.width = `${w}px`
    panel.style.left = `${Math.max(EDGE, Math.min(a.left, innerWidth - EDGE - w))}px`
    const below = innerHeight - a.bottom - GAP - EDGE
    const above = a.top - GAP - EDGE
    if (below >= Math.min(320, above)) {
      panel.style.top = `${a.bottom + GAP}px`
      panel.style.bottom = ''
      panel.style.maxHeight = `${below}px`
    } else {
      panel.style.top = ''
      panel.style.bottom = `${innerHeight - a.top + GAP}px`
      panel.style.maxHeight = `${above}px`
    }
  }

  const note = (text: string) => h('div', { class: 'pk-note' }, text)
  const status = (text: string) => {
    replace(list, note(text))
    position()
  }

  function build(places: Places, recent: Place[], query: string): Row[] {
    const q = query.trim().toLowerCase()
    const byId = new Map(places.folders.map((f) => [f.id, f]))
    const path = (f: Folder) => {
      const names: string[] = []
      for (let x = f.parent ? byId.get(f.parent) : undefined; x && names.length < 64; x = x.parent ? byId.get(x.parent) : undefined)
        names.unshift(x.name)
      return names.join(' / ')
    }
    const hit = (name: string) => !q || name.toLowerCase().includes(q)
    const rowOf = (p: Place, glyph: IconName): Row | undefined => {
      if (!p.folder) return { place: p, name: 'フォルダなし', sub: '', icon: glyph }
      const f = byId.get(p.folder)
      return f && { place: p, name: f.name, sub: path(f), icon: glyph }
    }
    const recents = recent
      .filter((p) => p.library === library)
      .map((p) => rowOf(p, 'clock'))
      .filter((r): r is Row => !!r && hit(r.name))
      .slice(0, MAX_RECENT)
    const taken = new Set(recents.map((r) => r.place?.folder ?? null))
    let folders = walk(places.folders).filter((f) => !taken.has(f.id) && hit(f.name))
    if (q) {
      const head = (f: Folder) => f.name.toLowerCase().startsWith(q)
      folders = [...folders.filter(head), ...folders.filter((f) => !head(f))]
    }
    const out = [...recents]
    if (!q && !taken.has(null)) out.push({ place: { library, folder: null }, name: 'フォルダなし', sub: '', icon: 'library' })
    for (const f of folders.slice(0, MAX_ROWS))
      out.push({ place: { library, folder: f.id }, name: f.name, sub: path(f), icon: 'folder' })
    const name = query.trim()
    if (name && !places.folders.some((f) => f.name.toLowerCase() === name.toLowerCase()))
      out.push({ create: name, name: `フォルダ「${name}」を作成`, sub: '', icon: 'plus' })
    return out
  }

  const rowEls = () => [...list.querySelectorAll<HTMLElement>('.pk-r')]

  const setActive = (i: number) => {
    if (!rows.length) return
    active = (i + rows.length) % rows.length
    for (const [k, el] of rowEls().entries()) {
      el.classList.toggle('hl', k === active)
      el.setAttribute('aria-selected', String(k === active))
    }
    const el = rowEls()[active]
    if (el) {
      input.setAttribute('aria-activedescendant', el.id)
      el.scrollIntoView({ block: 'nearest' })
    }
  }

  async function choose(r: Row) {
    if (r.place) {
      pick(r.place)
      return
    }
    if (!r.create) return
    try {
      pick(await o.catalog.createFolder(library, r.create))
    } catch (e) {
      if (closed) return
      list.append(note(`フォルダの作成に失敗しました：${errorText(e)}`))
    }
  }

  function render() {
    if (!loaded) return
    rows = build(loaded.places, loaded.recent, input.value)
    active = 0
    replace(
      list,
      rows.flatMap((r, i) => {
        const el = h(
          'div',
          { class: 'pk-r', role: 'option', id: `pk-r-${i}`, 'aria-selected': 'false' },
          icon(r.icon, 14, { stroke: 2 }),
          h('span', { class: 'pk-n' }, r.name),
          r.sub && h('span', { class: 'pk-s' }, r.sub),
        )
        el.addEventListener('pointerdown', (e) => e.preventDefault())
        el.addEventListener('pointermove', () => {
          if (active !== i) setActive(i)
        })
        el.addEventListener('click', () => void choose(r))
        return r.create && i > 0 ? [h('div', { class: 'pk-sep', role: 'separator' }), el] : el
      }),
    )
    if (!rows.length) list.append(note('一致するフォルダがありません'))
    setActive(0)
    position()
  }

  async function load() {
    const n = ++seq
    loaded = undefined
    status('読み込んでいます')
    try {
      const [places, recent] = await Promise.all([o.catalog.places(library), o.catalog.recent])
      if (n !== seq || closed) return
      loaded = { places, recent }
      render()
    } catch (e) {
      if (n === seq && !closed) status(`読み込みに失敗しました：${errorText(e)}`)
    }
  }

  function renderSegs() {
    segs.hidden = libs.length < 2
    replace(
      segs,
      libs.map((l) => {
        const b = h(
          'button',
          { type: 'button', class: 'seg', role: 'radio', 'aria-checked': String(l.id === library), title: l.name },
          l.locked && icon('lock', 12, { stroke: 2 }),
          l.name,
        )
        b.addEventListener('click', () => {
          if (library === l.id) return
          library = l.id
          renderSegs()
          void load()
          input.focus()
        })
        return b
      }),
    )
  }

  input.addEventListener('input', render)
  input.addEventListener('keydown', (e) => {
    if (e.isComposing) return
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      setActive(active + (e.key === 'ArrowDown' ? 1 : -1))
    } else if (e.key === 'Enter') {
      e.preventDefault()
      const r = rows[active]
      if (r && loaded) void choose(r)
    }
  })
  layer.addEventListener('pointerdown', (e) => {
    if (e.target === layer) close()
  })
  layer.addEventListener('keydown', (e) => {
    e.stopPropagation()
    if (e.key === 'Escape' && !e.isComposing) {
      e.preventDefault()
      close()
    }
  })
  for (const t of ['keyup', 'keypress']) layer.addEventListener(t, (e) => e.stopPropagation())

  root().append(layer)
  status('読み込んでいます')
  input.focus()
  o.catalog.libraries.then(
    (ls) => {
      if (closed) return
      libs = ls
      if (!libs.some((l) => l.id === library)) library = libs[0]?.id ?? ''
      renderSegs()
      if (library) void load()
      else status('許可されたライブラリがありません')
    },
    (e: unknown) => {
      if (!closed) status(`読み込みに失敗しました：${errorText(e)}`)
    },
  )
  return close
}
