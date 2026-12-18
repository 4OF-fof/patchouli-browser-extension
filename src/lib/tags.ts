import { h, icon, replace } from './dom.ts'

export interface TagFieldOptions {
  value: string[]
  suggestions: () => string[]
  onChange: (tags: string[]) => void
  /** chips は「タグを追加」を押すと入力欄に変わる。box は枠の中に常に入力欄を置く */
  variant: 'chips' | 'box'
  id?: string
  /** 並べるものの呼び名。既定は「タグ」 */
  noun?: string
}

const MAX_SUGGESTIONS = 8

/** タグの入力欄。Enter か読点で追加し、候補は Patchouli のタグから出す。 */
export function tagField(o: TagFieldOptions): { el: HTMLElement; set: (tags: string[]) => void } {
  const noun = o.noun ?? 'タグ'
  let tags = [...o.value]
  let editing = o.variant === 'box'
  let active = -1
  const root = h('div', { class: `tags tags-${o.variant}` })
  const list = h('div', { class: 'tags-list' })
  const input = h('input', {
    type: 'text',
    class: 'tags-input',
    placeholder: `${noun}を追加`,
    autocomplete: 'off',
    id: o.id,
    'aria-autocomplete': 'list',
  })
  const pop = h('div', { class: 'tags-pop', role: 'listbox', hidden: true })
  root.append(list, pop)

  const commit = (next: string[]) => {
    tags = next
    o.onChange(tags)
    render()
  }

  const add = (raw: string) => {
    const t = raw.trim().replace(/^#/, '')
    input.value = ''
    hidePop()
    if (!t || tags.includes(t)) return
    commit([...tags, t])
  }

  const matches = () => {
    const q = input.value.trim().toLowerCase()
    return o
      .suggestions()
      .filter((t) => !tags.includes(t) && (!q || t.toLowerCase().includes(q)))
      .slice(0, MAX_SUGGESTIONS)
  }

  const hidePop = () => {
    pop.hidden = true
    active = -1
  }

  const showPop = () => {
    const m = matches()
    active = Math.min(active, m.length - 1)
    replace(
      pop,
      m.map((t, i) => {
        const opt = h('div', { class: `tags-option${i === active ? ' active' : ''}`, role: 'option' }, t)
        opt.addEventListener('pointerdown', (e) => {
          e.preventDefault()
          add(t)
          input.focus()
        })
        return opt
      }),
    )
    pop.hidden = m.length === 0
  }

  input.addEventListener('input', () => {
    active = -1
    showPop()
  })
  input.addEventListener('focus', showPop)
  input.addEventListener('blur', () => {
    hidePop()
    if (input.value.trim()) add(input.value)
    if (o.variant === 'chips') {
      editing = false
      renderTail()
    }
  })
  input.addEventListener('keydown', (e) => {
    const m = matches()
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!m.length) return
      e.preventDefault()
      active = e.key === 'ArrowDown' ? (active + 1) % m.length : (active - 1 + m.length) % m.length
      showPop()
    } else if (e.key === 'Enter' || e.key === ',' || e.key === '、') {
      if (e.isComposing) return
      e.preventDefault()
      add((active >= 0 && m[active]) || input.value)
    } else if (e.key === 'Backspace' && !input.value && tags.length) {
      commit(tags.slice(0, -1))
      input.focus()
    } else if (e.key === 'Escape' && !pop.hidden) {
      e.preventDefault()
      e.stopPropagation()
      hidePop()
    }
  })

  const more = h('button', { type: 'button', class: 'chip-add' }, icon('plus', 12, { stroke: 2 }), `${noun}を追加`)
  more.addEventListener('click', () => {
    editing = true
    renderTail()
    input.focus()
  })

  function renderTail() {
    const tail = editing ? input : more
    const last = list.lastElementChild
    if (last === input || last === more) last.replaceWith(tail)
    else list.append(tail)
  }

  function render() {
    const chips = tags.map((t) => {
      const remove = h(
        'button',
        { type: 'button', class: 'chip-remove', 'aria-label': `${noun}「${t}」を削除` },
        icon('x', 12, { stroke: 2 }),
      )
      remove.addEventListener('click', () => commit(tags.filter((x) => x !== t)))
      return h('span', { class: 'chip' }, h('span', { class: 'chip-label' }, t), remove)
    })
    // 入力中の欄を外すとフォーカスが外れるので、欄はそのままにしてタグだけを並べ直す
    const tail = editing ? input : more
    for (const c of [...list.children]) if (c !== tail) c.remove()
    if (tail.parentNode !== list) list.append(tail)
    for (const c of chips) list.insertBefore(c, tail)
  }

  if (o.variant === 'box') root.addEventListener('click', (e) => e.target === list && input.focus())
  render()
  return {
    el: root,
    set: (next) => {
      tags = [...next]
      render()
    },
  }
}
