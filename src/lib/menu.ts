import { h, icon } from './dom.ts'
import { type Place, type PlaceIcon, type Places, ROOT, groupsIn, samePlace } from './places.ts'

export interface PlaceMenuOptions {
  lib: Places
  anchor: HTMLElement
  current?: Place
  /** 選べない所属に添える文字。返したものは選べない */
  disabledLabel?: (p: Place) => string | undefined
  /** cascade は下の階層を横に開く。drill は同じ場所で下の階層に切り替える（狭いポップアップ用） */
  mode: 'cascade' | 'drill'
  /** メニューを置く場所。既定は body */
  container?: ParentNode
  onPick: (p: Place) => void
  onClose?: () => void
}

interface Row {
  place: Place
  label: string
  icon: PlaceIcon
  sub: boolean
}

const GAP = 4
const EDGE = 8

function rowsOf(lib: Places, parent?: Place): Row[] {
  const groups = (p: Place): Row[] =>
    groupsIn(lib, p).map((g) => {
      const place = { project: g.project?.id ?? null, group: g.id }
      return { place, label: g.name, icon: 'group', sub: groupsIn(lib, place).length > 0 }
    })
  if (parent) return groups(parent)
  return [
    { place: ROOT, label: '所属なし', icon: 'none', sub: false },
    ...groups(ROOT),
    ...lib.projects.map((x): Row => {
      const place = { project: x.id, group: null }
      return { place, label: x.name, icon: 'project', sub: groupsIn(lib, place).length > 0 }
    }),
  ]
}

function placeAt(menu: HTMLElement, x: number, y: number) {
  menu.style.left = '0px'
  menu.style.top = '0px'
  menu.style.maxHeight = `${innerHeight - EDGE * 2}px`
  const r = menu.getBoundingClientRect()
  menu.style.left = `${Math.max(EDGE, Math.min(x, innerWidth - EDGE - r.width))}px`
  menu.style.top = `${Math.max(EDGE, Math.min(y, innerHeight - EDGE - r.height))}px`
}

const rowsIn = (menu: HTMLElement) => [...menu.querySelectorAll<HTMLButtonElement>(':scope > .menu-row')]

export interface ChoiceMenuOptions {
  anchor: HTMLElement
  choices: { value: string; label: string; badge?: string }[]
  current?: string
  /** 選べるものがないときに出す文 */
  empty: string
  onPick: (value: string) => void
}

/** 1 段だけのメニューを開く。閉じる関数を返す。 */
export function openChoiceMenu(o: ChoiceMenuOptions): () => void {
  const layer = h('div', { class: 'menu-layer' })
  document.body.append(layer)
  let closed = false
  const close = () => {
    if (closed) return
    closed = true
    layer.remove()
    removeEventListener('blur', close)
    o.anchor.focus()
  }
  layer.addEventListener('pointerdown', (e) => {
    if (e.target === layer) close()
  })
  addEventListener('blur', close)

  const menu = h('div', { class: 'menu', role: 'menu' })
  for (const c of o.choices) {
    const row = h(
      'button',
      { type: 'button', class: 'menu-row', role: 'menuitem' },
      h('span', { class: 'menu-label' }, c.label),
      c.badge ? h('span', { class: 'menu-badge' }, c.badge) : null,
      c.value === o.current ? icon('check', 14, { class: 'menu-check', stroke: 2 }) : null,
    )
    row.addEventListener('click', () => {
      close()
      o.onPick(c.value)
    })
    menu.append(row)
  }
  if (!o.choices.length) menu.append(h('div', { class: 'menu-row', 'aria-disabled': 'true' }, o.empty))
  layer.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      close()
      return
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    e.preventDefault()
    const rows = rowsIn(menu)
    const at = rows.indexOf(e.target as HTMLButtonElement)
    const next = e.key === 'ArrowDown' ? at + 1 : at - 1
    rows[(next + rows.length) % rows.length]?.focus()
  })
  layer.append(menu)
  const a = o.anchor.getBoundingClientRect()
  placeAt(menu, a.left, a.bottom + GAP)
  rowsIn(menu)[0]?.focus()
  return close
}

/** 所属を選ぶメニューを開く。閉じる関数を返す。 */
export function openPlaceMenu(o: PlaceMenuOptions): () => void {
  const layer = h('div', { class: 'menu-layer' })
  const container = o.container ?? document.body
  container.append(layer)
  const open: HTMLElement[] = []
  let closed = false

  const close = () => {
    if (closed) return
    closed = true
    layer.remove()
    removeEventListener('blur', close)
    o.onClose?.()
    o.anchor.focus()
  }
  layer.addEventListener('pointerdown', (e) => {
    if (e.target === layer) close()
  })
  addEventListener('blur', close)

  const pick = (p: Place) => {
    close()
    o.onPick(p)
  }

  const trimTo = (level: number) => {
    while (open.length > level) open.pop()?.remove()
  }

  const trailing = (r: Row, disabled: string | undefined) => {
    if (disabled) return h('span', { class: 'menu-badge' }, disabled)
    if (o.current && samePlace(o.current, r.place)) return icon('check', 14, { class: 'menu-check', stroke: 2 })
    return null
  }

  const rowIcon = (r: Row) => (r.icon === 'none' ? h('span', { class: 'menu-icon' }) : icon(r.icon, 14, { class: 'menu-icon', stroke: 2 }))

  function cascade(level: number, parent: Place | undefined, x: number, y: number) {
    trimTo(level)
    const menu = h('div', { class: 'menu', role: 'menu' })
    for (const r of rowsOf(o.lib, parent)) {
      const disabled = o.disabledLabel?.(r.place)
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
      const openSub = () => {
        const rr = row.getBoundingClientRect()
        const mr = menu.getBoundingClientRect()
        cascade(level + 1, r.place, rr.right + GAP, rr.top - GAP - 1)
        const sub = open[level + 1]
        if (!sub) return
        const sr = sub.getBoundingClientRect()
        if (rr.right + GAP + sr.width > innerWidth - EDGE) placeAt(sub, mr.left - GAP - sr.width, rr.top - GAP - 1)
      }
      row.addEventListener('pointerenter', () => {
        for (const x of rowsIn(menu)) x.classList.toggle('open', x === row && r.sub)
        if (r.sub) openSub()
        else trimTo(level + 1)
      })
      row.addEventListener('click', () => {
        if (!disabled) pick(r.place)
      })
      row.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowRight' && r.sub) {
          e.preventDefault()
          row.classList.add('open')
          openSub()
          const sub = open[level + 1]
          if (sub) rowsIn(sub)[0]?.focus()
        } else if (e.key === 'ArrowLeft' && level > 0) {
          e.preventDefault()
          trimTo(level)
          open[level - 1]?.querySelector<HTMLButtonElement>('.menu-row.open')?.focus()
        }
      })
      menu.append(row)
    }
    layer.append(menu)
    open.push(menu)
    placeAt(menu, x, y)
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
    for (const r of rowsOf(o.lib, parent?.place)) {
      const disabled = o.disabledLabel?.(r.place)
      const row = h(
        'button',
        { type: 'button', class: 'menu-row', role: 'menuitem', 'aria-disabled': disabled ? 'true' : undefined },
        rowIcon(r),
        h('span', { class: 'menu-label' }, r.label),
        trailing(r, disabled),
      )
      row.addEventListener('click', () => {
        if (!disabled) pick(r.place)
      })
      if (!r.sub) {
        menu.append(row)
        continue
      }
      const more = h(
        'button',
        { type: 'button', class: 'menu-more', 'aria-label': `「${r.label}」のグループを表示` },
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
    layer.append(menu)
    open.push(menu)
    const a = o.anchor.getBoundingClientRect()
    placeAt(menu, a.left, a.bottom + GAP)
    const first = menu.querySelector<HTMLButtonElement>('.menu-row')
    first?.focus()
  }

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
    const rows = [...menu.querySelectorAll<HTMLButtonElement>('.menu-row')]
    const at = rows.indexOf(e.target as HTMLButtonElement)
    const next = e.key === 'ArrowDown' ? at + 1 : at - 1
    rows[(next + rows.length) % rows.length]?.focus()
  })

  if (o.mode === 'cascade') {
    const a = o.anchor.getBoundingClientRect()
    cascade(0, undefined, a.left, a.bottom + GAP)
    open[0] && rowsIn(open[0])[0]?.focus()
  } else {
    drill([])
  }
  return close
}
