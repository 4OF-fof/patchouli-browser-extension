import { type IconName, h, icon, replace } from '../lib/dom.ts'
import { type Toast, type ToastKind, ask, errorText } from '../lib/messages.ts'
import { openPlaceMenu } from '../lib/menu.ts'
import { type Places, ROOT, iconOfPlace, placeName, samePlace } from '../lib/places.ts'
import { tagField } from '../lib/tags.ts'
import { root } from './root.ts'

/** 保存したことを知らせてから閉じるまでの長さ（ms）。 */
const AUTO_CLOSE = 6000
/** 一度に並べる数。多ければ古いものから閉じる。 */
const MAX = 3

const ICONS: Record<ToastKind, IconName> = {
  image: 'image',
  audio: 'audio',
  video: 'video',
  url: 'link',
  note: 'note',
}

interface Card {
  toast: Toast
  el: HTMLElement
  head: HTMLElement
  sub: HTMLElement
  editBtn?: HTMLButtonElement
  edit?: HTMLElement
}

const cards = new Map<string, Card>()
let stack: HTMLElement | undefined
let lib: Places | undefined
let loading: Promise<Places | undefined> | undefined

/** 保存先の名前とタグの候補。開くたびに読み直す。 */
function loadPlaces(fresh = false): Promise<Places | undefined> {
  if (fresh || !loading)
    loading = ask({ type: 'places' }).then(
      (l) => (lib = l),
      () => lib,
    )
  return loading
}

function subText(t: Toast): string {
  if (t.state === 'failed') return t.error ? `保存に失敗しました：${t.error}` : '保存に失敗しました'
  if (t.state === 'saving')
    return t.total ? `ファイルを取り込んでいます（${t.done ?? 0}/${t.total} 件）` : '保存しています'
  const name = t.place && !samePlace(t.place, ROOT) ? placeName(lib, t.place) : ''
  return name ? `${name} に保存しました` : '保存しました'
}

function setSub(c: Card, text = subText(c.toast), danger = c.toast.state === 'failed') {
  c.sub.textContent = text
  c.sub.classList.toggle('danger', danger)
}

function close(c: Card) {
  c.el.remove()
  cards.delete(c.toast.key)
  if (cards.size) return
  stack?.remove()
  stack = undefined
}

function button(label: string, onClick: () => void, cls = 'toast-act') {
  const b = h('button', { type: 'button', class: cls }, label)
  b.addEventListener('click', onClick)
  return b
}

function setEditing(c: Card, on: boolean) {
  c.el.toggleAttribute('data-paused', on)
  c.editBtn?.setAttribute('aria-pressed', String(on))
  c.edit?.remove()
  c.edit = on ? editPanel(c) : undefined
  if (c.edit) c.head.after(c.edit)
}

function editPanel(c: Card): HTMLElement {
  const t = c.toast
  const id = t.id ?? ''
  const fail = (e: unknown) => setSub(c, `変更に失敗しました：${errorText(e)}`, true)

  const placeIcon = h('span', { class: 'select-icon' })
  const placeValue = h('span', { class: 'select-value' })
  const placeBtn = h(
    'button',
    { type: 'button', class: 'select toast-place', 'aria-label': '保存先', 'aria-haspopup': 'menu' },
    placeIcon,
    placeValue,
    icon('chevronDown', 14, { stroke: 2 }),
  )
  const renderPlace = () => {
    const p = t.place ?? ROOT
    replace(placeIcon, icon(iconOfPlace(p), 14, { stroke: 2 }))
    placeValue.textContent = placeName(lib, p)
  }
  placeBtn.addEventListener('click', async () => {
    const l = await loadPlaces()
    if (!l) return
    openPlaceMenu({
      lib: l,
      anchor: placeBtn,
      current: t.place ?? ROOT,
      mode: 'cascade',
      container: root(),
      onPick: (p) => {
        if (t.place && samePlace(p, t.place)) return
        t.place = p
        renderPlace()
        setSub(c)
        void ask({ type: 'move', ids: [id, ...(t.attached ?? [])], place: p }).catch(fail)
      },
    })
  })

  let tags = [...(t.tags ?? [])]
  const field = tagField({
    value: tags,
    variant: 'chips',
    suggestions: () => lib?.tags ?? [],
    onChange: (next) => {
      for (const tag of next) if (!tags.includes(tag)) void ask({ type: 'tag', id, tag, on: true }).catch(fail)
      for (const tag of tags) if (!next.includes(tag)) void ask({ type: 'tag', id, tag, on: false }).catch(fail)
      tags = next
      t.tags = next
    },
  })

  renderPlace()
  void loadPlaces(true).then(renderPlace)
  return h(
    'div',
    { class: 'toast-edit' },
    h('div', { class: 'toast-row' }, h('span', { class: 'toast-k' }, '保存先'), placeBtn),
    h('div', { class: 'toast-row' }, h('span', { class: 'toast-k toast-k-top' }, 'タグ'), field.el),
    h('div', { class: 'toast-foot' }, button('完了', () => setEditing(c, false), 'btn toast-done')),
  )
}

function bar(t: Toast, onEnd: () => void): HTMLElement | null {
  if (t.state === 'saving') {
    const fill = h('div', { class: 'toast-fill' })
    if (t.total) fill.style.width = `${Math.round(((t.done ?? 0) / t.total) * 100)}%`
    else fill.classList.add('unknown')
    return h('div', { class: 'toast-bar', 'aria-hidden': 'true' }, fill)
  }
  if (t.state !== 'saved') return null
  const count = h('div', { class: 'toast-count' })
  count.style.animationDuration = `${AUTO_CLOSE}ms`
  count.addEventListener('animationend', onEnd)
  return h('div', { class: 'toast-bar', 'aria-hidden': 'true' }, count)
}

function render(c: Card) {
  const t = c.toast
  const actions: HTMLButtonElement[] = []
  c.editBtn = undefined
  if (t.state === 'failed') {
    const purge = !!t.trashed
    const retry = () => void ask({ type: 'retry', key: t.key, purge }).catch(() => {})
    actions.push(button(purge ? '完全に削除して保存' : '再試行', retry, 'toast-act danger'))
  } else if (t.state === 'saved' && t.id) {
    c.editBtn = button('変更', () => setEditing(c, !c.edit))
    c.editBtn.setAttribute('aria-pressed', 'false')
    actions.push(c.editBtn)
    const link = t.link
    if (link)
      actions.push(
        button('開く', () => {
          ask({ type: 'open-item', link }).then(
            () => close(c),
            (e: unknown) => setSub(c, `Voile を開けませんでした：${errorText(e)}`, true),
          )
        }),
      )
  }
  const x = h('button', { type: 'button', class: 'toast-x', 'aria-label': '閉じる' }, icon('x', 14, { stroke: 2 }))
  x.addEventListener('click', () => close(c))
  replace(
    c.head,
    h(
      'div',
      { class: 'toast-visual', 'aria-hidden': 'true' },
      t.thumb ? h('img', { src: t.thumb, alt: '' }) : icon(ICONS[t.kind], 20, { stroke: 1.5 }),
    ),
    h('div', { class: 'toast-text' }, h('span', { class: 'toast-name' }, t.name), c.sub),
    t.state === 'saving' && icon('spinner', 16, { class: 'toast-spin' }),
    actions,
    x,
  )
  setSub(c)
  c.edit?.remove()
  c.edit = undefined
  c.el.removeAttribute('data-paused')
  replace(c.el, c.head, bar(t, () => close(c)))
  // 保存先の名前をフォルダの一覧から引けなければ読み直す。一覧を読んだあとに作られたフォルダもある
  if (t.state === 'saved' && t.place && !samePlace(t.place, ROOT) && !placeName(lib, t.place))
    void loadPlaces(!!lib).then(() => setSub(c))
}

/** 保存の進み具合と結果を、ページの右下に出す。保存先とタグは、その場で変えられる。 */
export function showToast(t: Toast) {
  const now = cards.get(t.key)
  if (now?.el.isConnected) {
    now.toast = t
    render(now)
    return
  }
  if (!stack?.isConnected) {
    cards.clear()
    stack = h('div', { class: 'toasts' })
    root().append(stack)
  }
  const c: Card = {
    toast: t,
    el: h('div', { class: 'toast', role: 'status' }),
    head: h('div', { class: 'toast-head' }),
    sub: h('span', { class: 'toast-sub' }),
  }
  cards.set(t.key, c)
  stack.append(c.el)
  render(c)
  for (const old of cards.values()) {
    if (cards.size <= MAX) break
    close(old)
  }
}
