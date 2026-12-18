import { h, icon, replace } from '../lib/dom.ts'
import { type SaveWindow, type WindowAnswer, type WindowDuplicate, ask } from '../lib/messages.ts'
import { type Place, iconOfPlace } from '../lib/places.ts'
import { tagField } from '../lib/tags.ts'
import { Catalog, openPicker } from './picker.ts'
import { root } from './root.ts'

const KIND = { image: '画像', video: '動画', audio: '音声' } as const

const DUPLICATES: { value: WindowDuplicate; label: string }[] = [
  { value: 'use', label: '既存を使用' },
  { value: 'both', label: '両方を保存' },
]

/** 開いているウィンドウをキャンセルして閉じる。 */
let cancelOpen: (() => void) | undefined

/**
 * ページの右上に保存時のウィンドウを重ねる。名前・タグ・メモ・保存先を直して保存し、キャンセルしたら null を返す。
 * 開いた時点でバックグラウンドが取得を始めており、同じ内容の項目が保存先のライブラリにあれば上に出して、既存を使うか両方を残すかを選ばせる。
 */
export function openSaveWindow(w: SaveWindow, signal: AbortSignal): Promise<WindowAnswer | null> {
  cancelOpen?.()
  return new Promise((resolve) => {
    const catalog = new Catalog()
    const { item } = w
    const what = item.kind === 'url' ? '' : KIND[item.kind]
    let place: Place = w.place
    let tags = [...w.tags]
    let duplicate = w.duplicate
    let suggestions: string[] = []
    let nameEdited = false
    let closePicker: (() => void) | undefined
    let dupSeq = 0
    let done = false

    const name = h('input', { type: 'text', class: 'field', id: 'save-name', value: w.name, autocomplete: 'off', spellcheck: 'false' })
    name.addEventListener('input', () => {
      nameEdited = true
    })
    const tagBox = tagField({ value: tags, suggestions: () => suggestions, onChange: (t) => (tags = t), variant: 'box', id: 'save-tags' })
    const memo = h('textarea', { class: 'field', id: 'save-memo', rows: 2 })
    const placeIcon = h('span', { class: 'select-icon' }, icon(iconOfPlace(place), 14, { stroke: 2 }))
    const placeValue = h('span', { class: 'select-value' }, w.placeLabel || '保存先を選択')
    const placeBtn = h(
      'button',
      { type: 'button', class: 'select', id: 'save-place', 'aria-haspopup': 'dialog' },
      placeIcon,
      placeValue,
      icon('chevronDown', 14, { stroke: 2 }),
    )

    const banText = h('span')
    const segs = DUPLICATES.map((d) => {
      const b = h('button', { type: 'button', class: 'seg', role: 'radio', 'aria-checked': String(d.value === duplicate) }, d.label)
      b.addEventListener('click', () => {
        duplicate = d.value
        for (const x of segs) x.setAttribute('aria-checked', String(x === b))
      })
      return b
    })
    const banner = h(
      'div',
      { class: 'ban', hidden: true },
      h('div', { class: 'ban-t' }, icon('alert', 14, { stroke: 2 }), banText),
      h('div', { class: 'segs', role: 'radiogroup', 'aria-label': '重複時の動作' }, segs),
    )

    const preview = item.kind === 'image' ? h('img', { class: 'save-preview', src: item.src, alt: '' }) : null
    preview?.addEventListener('error', () => preview.remove())

    const cancelBtn = h('button', { type: 'button', class: 'btn' }, 'キャンセル')
    const saveBtn = h('button', { type: 'button', class: 'btn btn-primary' }, '保存')
    const field = (label: string, id: string, el: HTMLElement) =>
      h('div', { class: 'save-field' }, h('label', { class: 'lbl', for: id }, label), el)
    const win = h(
      'div',
      { class: 'save', role: 'dialog', 'aria-label': 'Patchouli に保存', tabindex: '-1' },
      banner,
      preview,
      field('名前', 'save-name', name),
      field('タグ', 'save-tags', tagBox.el),
      field('メモ', 'save-memo', memo),
      field('保存先', 'save-place', placeBtn),
      h('div', { class: 'save-buttons' }, cancelBtn, saveBtn),
    )

    const finish = (a: WindowAnswer | null) => {
      if (done) return
      done = true
      closePicker?.()
      win.remove()
      if (cancelOpen === cancel) cancelOpen = undefined
      signal.removeEventListener('abort', cancel)
      resolve(a)
    }
    const cancel = () => finish(null)

    const submit = () => {
      if (!place.library) {
        placeBtn.click()
        return
      }
      // 入力中のタグは、フォーカスが外れたときに追加される
      const focused = root().activeElement
      if (focused instanceof HTMLElement) focused.blur()
      const n = name.value.trim()
      finish({ ...(nameEdited && n && n !== w.name && { name: n }), tags, memo: memo.value.trim(), place, duplicate })
    }

    const loadTags = () =>
      catalog.places(place.library).then(
        (p) => {
          suggestions = p.tags
        },
        () => {
          suggestions = []
        },
      )

    const checkDuplicate = () => {
      if (!what || !place.library) return
      const n = ++dupSeq
      banner.hidden = true
      ask({ type: 'duplicates', id: w.id, library: place.library }).then(
        (r) => {
          if (n !== dupSeq || done) return
          banner.hidden = !r
          if (r) banText.textContent = r.where ? `同じ${what}が「${r.where}」に存在します` : `同じ${what}がすでに存在します`
        },
        () => {},
      )
    }

    const setPlace = (p: Place) => {
      const moved = p.library !== place.library
      place = p
      replace(placeIcon, icon(iconOfPlace(p), 14, { stroke: 2 }))
      void catalog.label(p).then((label) => {
        if (label && place === p) placeValue.textContent = label
      })
      if (moved) {
        checkDuplicate()
        void loadTags()
      }
    }

    placeBtn.addEventListener('click', () => {
      closePicker?.()
      closePicker = openPicker({
        catalog,
        anchor: placeBtn,
        current: place,
        onPick: setPlace,
        onClose: () => {
          closePicker = undefined
        },
      })
    })
    cancelBtn.addEventListener('click', cancel)
    saveBtn.addEventListener('click', submit)
    win.addEventListener('keydown', (e) => {
      e.stopPropagation()
      if (e.isComposing || e.defaultPrevented) return
      if (e.key === 'Escape') {
        e.preventDefault()
        cancel()
      } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey || e.target === name)) {
        e.preventDefault()
        submit()
      }
    })
    for (const t of ['keyup', 'keypress']) win.addEventListener(t, (e) => e.stopPropagation())

    cancelOpen = cancel
    signal.addEventListener('abort', cancel, { once: true })
    root().append(win)
    name.focus()
    name.select()
    void loadTags()
    checkDuplicate()
  })
}
