import { h, icon, replace } from './dom.ts'
import { errorText } from './messages.ts'
import { type Folder, type Library, type Place, type Places, foldersIn, samePlace } from './places.ts'

export interface PlaceMenuOptions {
  libraries: Library[]
  /** ライブラリのフォルダとタグ。そのライブラリを開いたときに読む */
  load: (library: string) => Promise<Places>
  anchor: HTMLElement
  current?: Place
  /** 選べない保存先に添える文字。返したものは選べない */
  disabledLabel?: (p: Place) => string | undefined
  /** cascade は下の階層を横に開く。drill は同じ場所で下の階層に切り替える（狭いポップアップ用） */
  mode: 'cascade' | 'drill'
  /** メニューを置く場所。既定は body */
  container?: ParentNode
  onPick: (p: Place) => void
  /** 1 段目の先頭に置く、保存先を決めずに既定へ任せる行。current なら印を付ける */
  reset?: { label: string; current: boolean; run: () => void }
  /** 1 段目の最後に置く、ほかのライブラリを許可する操作 */
  onAllow?: () => void
  onClose?: () => void
}

interface Row {
  place: Place
  label: string
  /** 下の階層がある */
  sub: boolean
  /** ライブラリの行。選ぶのではなく、中のフォルダを開く */
  library?: Library
}

const GAP = 4
const EDGE = 8

function placeAt(menu: HTMLElement, x: number, y: number) {
  menu.style.left = '0px'
  menu.style.top = '0px'
  menu.style.maxHeight = `${innerHeight - EDGE * 2}px`
  const r = menu.getBoundingClientRect()
  menu.style.left = `${Math.max(EDGE, Math.min(x, innerWidth - EDGE - r.width))}px`
  menu.style.top = `${Math.max(EDGE, Math.min(y, innerHeight - EDGE - r.height))}px`
}

const rowsIn = (menu: HTMLElement) => [...menu.querySelectorAll<HTMLButtonElement>(':scope > .menu-row')]

function folderRows(library: string, folders: Folder[], parent: string | null): Row[] {
  const rows = foldersIn(folders, parent).map(
    (f): Row => ({ place: { library, folder: f.id }, label: f.name, sub: foldersIn(folders, f.id).length > 0 }),
  )
  return parent ? rows : [{ place: { library, folder: null }, label: 'フォルダなし', sub: false }, ...rows]
}

const note = (text: string) => h('div', { class: 'menu-row', 'aria-disabled': 'true' }, h('span', { class: 'menu-label' }, text))

/** メニューを重ねる層。外側をクリックするか、ウィンドウからフォーカスが外れるか、Esc で閉じる。↑↓ で同じメニューの行を移る。 */
function menuLayer(container: ParentNode, anchor: HTMLElement, onClose?: () => void) {
  const layer = h('div', { class: 'menu-layer' })
  container.append(layer)
  let closed = false
  const close = () => {
    if (closed) return
    closed = true
    layer.remove()
    removeEventListener('blur', close)
    onClose?.()
    anchor.focus()
  }
  layer.addEventListener('pointerdown', (e) => {
    if (e.target === layer) close()
  })
  addEventListener('blur', close)
  layer.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      close()
      return
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    const menu = (e.target as HTMLElement).closest<HTMLElement>('.menu')
    if (!menu) return
    e.preventDefault()
    const rows = [...menu.querySelectorAll<HTMLButtonElement>('button.menu-row')]
    const at = rows.indexOf(e.target as HTMLButtonElement)
    const next = e.key === 'ArrowDown' ? at + 1 : at - 1
    rows[(next + rows.length) % rows.length]?.focus()
  })
  return { layer, close }
}

export interface MenuAction {
  label: string
  run: () => void
}

/** 操作を並べたメニューを、anchor の右端にそろえて下に開く。 */
export function openActionMenu(anchor: HTMLElement, actions: MenuAction[]) {
  const { layer, close } = menuLayer(document.body, anchor)
  const menu = h(
    'div',
    { class: 'menu', role: 'menu' },
    actions.map((a) => {
      const row = h('button', { type: 'button', class: 'menu-row', role: 'menuitem' }, h('span', { class: 'menu-label' }, a.label))
      row.addEventListener('click', () => {
        close()
        a.run()
      })
      return row
    }),
  )
  layer.append(menu)
  const r = anchor.getBoundingClientRect()
  placeAt(menu, r.right - menu.getBoundingClientRect().width, r.bottom + GAP)
  menu.querySelector<HTMLButtonElement>('.menu-row')?.focus()
}

/** 保存先を選ぶメニューを開く。許可されたライブラリが 2 つ以上なら、1 段目にライブラリを並べる。閉じる関数を返す。 */
export function openPlaceMenu(o: PlaceMenuOptions): () => void {
  const { layer, close } = menuLayer(o.container ?? document.body, o.anchor, o.onClose)
  const open: HTMLElement[] = []
  const loaded = new Map<string, Promise<Places>>()

  const pick = (p: Place) => {
    close()
    o.onPick(p)
  }

  const trimTo = (level: number) => {
    while (open.length > level) open.pop()?.remove()
  }

  const placesOf = (library: string) => {
    let p = loaded.get(library)
    if (!p) {
      p = o.load(library)
      loaded.set(library, p)
      p.catch(() => loaded.delete(library))
    }
    return p
  }

  async function rowsFor(parent: Row | undefined): Promise<Row[]> {
    if (parent) {
      const { library, folder } = parent.place
      return folderRows(library, (await placesOf(library)).folders, parent.library ? null : folder)
    }
    const [only, ...rest] = o.libraries
    if (only && !rest.length) return folderRows(only.id, (await placesOf(only.id)).folders, null)
    return o.libraries.map((l) => ({ place: { library: l.id, folder: null }, label: l.name, sub: true, library: l }))
  }

  /** 階層の行を読み込みながら出す。読み終えたら fill で行を並べる。 */
  function load(menu: HTMLElement, parent: Row | undefined, fill: (rows: Row[]) => void) {
    const waiting = note('読み込んでいます')
    menu.append(waiting)
    rowsFor(parent).then(
      (rows) => {
        if (!menu.isConnected) return
        waiting.remove()
        if (!parent && o.reset) {
          const { label, current, run } = o.reset
          const reset = h(
            'button',
            { type: 'button', class: 'menu-row', role: 'menuitem' },
            h('span', { class: 'menu-icon' }),
            h('span', { class: 'menu-label' }, label),
            current && icon('check', 14, { class: 'menu-check', stroke: 2 }),
          )
          reset.addEventListener('pointerenter', () => {
            for (const x of rowsIn(menu)) x.classList.remove('open')
            trimTo(1)
          })
          reset.addEventListener('click', () => {
            close()
            run()
          })
          menu.append(reset, h('div', { class: 'menu-sep', role: 'separator' }))
        }
        if (!rows.length) menu.append(note('許可されたライブラリがありません'))
        fill(rows)
        if (!parent && o.onAllow) {
          const allow = h(
            'button',
            { type: 'button', class: 'menu-row', role: 'menuitem' },
            h('span', { class: 'menu-icon' }),
            h('span', { class: 'menu-label' }, 'ほかのライブラリを許可'),
          )
          const onAllow = o.onAllow
          allow.addEventListener('click', () => {
            close()
            onAllow()
          })
          menu.append(h('div', { class: 'menu-sep', role: 'separator' }), allow)
        }
      },
      (e: unknown) => {
        if (menu.isConnected) replace(menu, note(`読み込みに失敗しました：${errorText(e)}`))
      },
    )
  }

  const trailing = (r: Row, disabled: string | undefined) => {
    if (disabled) return h('span', { class: 'menu-badge' }, disabled)
    if (r.library?.locked) return icon('lock', 14, { class: 'menu-chevron', stroke: 2 })
    const here = o.current && (r.library ? o.current.library === r.library.id : samePlace(o.current, r.place))
    return here ? icon('check', 14, { class: 'menu-check', stroke: 2 }) : null
  }

  const rowIcon = (r: Row) =>
    r.library
      ? icon('library', 14, { class: 'menu-icon', stroke: 2 })
      : r.place.folder
        ? icon('folder', 14, { class: 'menu-icon', stroke: 2 })
        : h('span', { class: 'menu-icon' })

  function cascade(level: number, parent: Row | undefined, position: (menu: HTMLElement) => void, focus: boolean) {
    trimTo(level)
    const menu = h('div', { class: 'menu', role: 'menu' })
    layer.append(menu)
    open.push(menu)
    position(menu)
    load(menu, parent, (rows) => {
      for (const r of rows) {
        const disabled = r.library ? undefined : o.disabledLabel?.(r.place)
        const row = h(
          'button',
          {
            type: 'button',
            class: 'menu-row',
            role: 'menuitem',
            'aria-disabled': disabled ? 'true' : undefined,
            'aria-haspopup': r.sub ? 'menu' : undefined,
          },
          rowIcon(r),
          h('span', { class: 'menu-label' }, r.label),
          trailing(r, disabled),
          r.sub && icon('chevronRight', 14, { class: 'menu-chevron', stroke: 2 }),
        )
        const openSub = (focusSub: boolean) => {
          for (const x of rowsIn(menu)) x.classList.toggle('open', x === row)
          const rr = row.getBoundingClientRect()
          const mr = menu.getBoundingClientRect()
          cascade(
            level + 1,
            r,
            (sub) => {
              const right = rr.right + GAP
              const w = sub.getBoundingClientRect().width
              placeAt(sub, right + w > innerWidth - EDGE ? mr.left - GAP - w : right, rr.top - GAP - 1)
            },
            focusSub,
          )
        }
        // 鍵の開いていない秘匿ライブラリは、開くとコアがロックの解除を求めるので、カーソルを合わせただけでは開かない
        row.addEventListener('pointerenter', () => {
          if (r.sub && !r.library?.locked) {
            openSub(false)
            return
          }
          for (const x of rowsIn(menu)) x.classList.remove('open')
          trimTo(level + 1)
        })
        row.addEventListener('click', () => {
          if (r.library) openSub(true)
          else if (!disabled) pick(r.place)
        })
        row.addEventListener('keydown', (e) => {
          if (e.key === 'ArrowRight' && r.sub) {
            e.preventDefault()
            openSub(true)
          } else if (e.key === 'ArrowLeft' && level > 0) {
            e.preventDefault()
            trimTo(level)
            open[level - 1]?.querySelector<HTMLButtonElement>('.menu-row.open')?.focus()
          }
        })
        menu.append(row)
      }
      position(menu)
      if (focus) rowsIn(menu)[0]?.focus()
    })
  }

  function drill(stack: Row[]) {
    trimTo(0)
    const parent = stack.at(-1)
    const menu = h('div', { class: 'menu', role: 'menu' })
    if (parent) {
      const back = h(
        'button',
        { type: 'button', class: 'menu-row menu-back', role: 'menuitem' },
        icon('chevronLeft', 14, { class: 'menu-icon', stroke: 2 }),
        h('span', { class: 'menu-label' }, parent.label),
      )
      back.addEventListener('click', () => drill(stack.slice(0, -1)))
      menu.append(back)
    }
    layer.append(menu)
    open.push(menu)
    const a = o.anchor.getBoundingClientRect()
    placeAt(menu, a.left, a.bottom + GAP)
    menu.querySelector<HTMLButtonElement>('.menu-row')?.focus()
    load(menu, parent, (rows) => {
      for (const r of rows) {
        const disabled = r.library ? undefined : o.disabledLabel?.(r.place)
        const row = h(
          'button',
          { type: 'button', class: 'menu-row', role: 'menuitem', 'aria-disabled': disabled ? 'true' : undefined },
          rowIcon(r),
          h('span', { class: 'menu-label' }, r.label),
          trailing(r, disabled),
          r.library && icon('chevronRight', 14, { class: 'menu-chevron', stroke: 2 }),
        )
        if (r.library) {
          row.addEventListener('click', () => drill([...stack, r]))
          menu.append(row)
          continue
        }
        row.addEventListener('click', () => {
          if (!disabled) pick(r.place)
        })
        if (!r.sub) {
          menu.append(row)
          continue
        }
        const more = h(
          'button',
          { type: 'button', class: 'menu-more', 'aria-label': `「${r.label}」のサブフォルダを表示` },
          icon('chevronRight', 14, { stroke: 2 }),
        )
        more.addEventListener('click', () => drill([...stack, r]))
        row.addEventListener('keydown', (e) => {
          if (e.key === 'ArrowRight') {
            e.preventDefault()
            drill([...stack, r])
          }
        })
        menu.append(h('div', { class: 'menu-split' }, row, more))
      }
      placeAt(menu, a.left, a.bottom + GAP)
      menu.querySelector<HTMLButtonElement>(parent ? '.menu-row:not(.menu-back)' : '.menu-row')?.focus()
    })
  }

  if (o.mode === 'cascade') {
    const a = o.anchor.getBoundingClientRect()
    cascade(0, undefined, (m) => placeAt(m, a.left, a.bottom + GAP), true)
  } else {
    drill([])
  }
  return close
}
