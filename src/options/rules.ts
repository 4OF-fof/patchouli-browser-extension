import { h, icon, replace } from '../lib/dom.ts'
import { openActionMenu } from '../lib/menu.ts'
import { normalizeUrl, rewrite, ruleFromExample } from '../lib/rules.ts'
import type { Rule, Settings } from '../lib/settings.ts'

export interface RulesPageOptions {
  /** 戻る操作の付いた見出し */
  head: (title: string, ...actions: HTMLElement[]) => HTMLElement
  settings: () => Settings
  update: (patch: Partial<Settings>) => Promise<void>
}

const result = (url: string, ok: boolean) =>
  h(
    'div',
    { class: `result ${ok ? 'result-ok' : 'result-ng'}` },
    icon(ok ? 'circleCheck' : 'circleX', 14),
    h('span', { class: 'mono' }, url),
  )

const note = (text: string) => h('div', { class: 'result result-none' }, text)

const textInput = (id: string) =>
  h('input', { type: 'text', class: 'input mono', id, spellcheck: 'false', autocomplete: 'off' })

const field = (label: string, input: HTMLInputElement) =>
  h('div', { class: 'form-field' }, h('label', { class: 'form-label', for: input.id }, label), input)

/** 規則の追加と編集。変更前と変更後の URL を入れると規則を作り、変更前の URL に当てた結果を出す。 */
function ruleForm(initial: Rule | undefined, done: (r: Rule | undefined) => void): HTMLElement {
  const before = textInput('rule-before')
  const after = textInput('rule-after')
  const host = textInput('rule-host')
  const find = textInput('rule-find')
  const change = textInput('rule-replace')
  if (initial) {
    host.value = initial.host
    find.value = initial.find
    change.value = initial.replace
  }
  const preview = h('div')
  const cancel = h('button', { type: 'button', class: 'btn' }, 'キャンセル')
  const submit = h('button', { type: 'submit', class: 'btn btn-primary' }, initial ? '保存' : '追加')

  const candidate = (): Rule => ({ on: initial?.on ?? true, host: host.value.trim(), find: find.value, replace: change.value })
  const sync = () => {
    const r = candidate()
    submit.disabled = !r.host || !r.find
    const b = normalizeUrl(before.value)
    if (!b) {
      replace(preview)
      return
    }
    const got = rewrite(b, [{ ...r, on: true }])
    const want = normalizeUrl(after.value)
    replace(preview, got ? result(got, !want || got === want) : note('変更前の URL に規則が一致しません'))
  }
  const generate = () => {
    const r = ruleFromExample(before.value, after.value)
    if (r) {
      host.value = r.host
      find.value = r.find
      change.value = r.replace
    }
    sync()
  }
  for (const x of [before, after]) x.addEventListener('input', generate)
  for (const x of [host, find, change]) x.addEventListener('input', sync)

  const form = h(
    'form',
    { class: 'rule-form' },
    field('変更前の URL', before),
    field('変更後の URL', after),
    h('div', { class: 'form-grid' }, field('対象', host), field('検索', find), field('置換', change)),
    preview,
    h('div', { class: 'form-actions' }, cancel, submit),
  )
  form.addEventListener('submit', (e) => {
    e.preventDefault()
    if (!submit.disabled) done(candidate())
  })
  form.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return
    e.preventDefault()
    done(undefined)
  })
  cancel.addEventListener('click', () => done(undefined))
  sync()
  requestAnimationFrame(() => (initial ? find : before).focus())
  return form
}

/** URL の書き換え規則の一覧と、規則を当てた結果の確認。 */
export function rulesPage(o: RulesPageOptions): { el: HTMLElement; render: () => void } {
  const addBtn = h('button', { type: 'button', class: 'btn' }, icon('plus', 14, { stroke: 2 }), '規則を追加')
  const formSlot = h('div')
  const table = h('div', { class: 'rules' })
  const checkInput = textInput('rule-check')
  checkInput.placeholder = 'URL を入力'
  const checkResult = h('div')

  /** index が undefined なら追加 */
  const openForm = (index: number | undefined, from: HTMLElement) => {
    addBtn.disabled = true
    replace(
      formSlot,
      ruleForm(index === undefined ? undefined : o.settings().rules[index], (r) => {
        replace(formSlot)
        addBtn.disabled = false
        from.focus()
        if (!r) return
        const rules = o.settings().rules
        void o.update({ rules: index === undefined ? [...rules, r] : rules.map((x, k) => (k === index ? r : x)) })
      }),
    )
  }
  addBtn.addEventListener('click', () => openForm(undefined, addBtn))

  const ruleRow = (r: Rule, i: number) => {
    const sw = h('button', {
      type: 'button',
      class: 'switch',
      role: 'switch',
      'aria-checked': String(r.on),
      'aria-label': `「${r.host}」の規則`,
    })
    sw.addEventListener('click', () => {
      void o.update({ rules: o.settings().rules.map((x, k) => (k === i ? { ...x, on: !x.on } : x)) })
    })
    const more = h(
      'button',
      { type: 'button', class: 'icon-btn', 'aria-label': `「${r.host}」の規則のその他の操作`, 'aria-haspopup': 'menu' },
      icon('more', 16),
    )
    more.addEventListener('click', () =>
      openActionMenu(more, [
        { label: '編集', run: () => openForm(i, more) },
        { label: '削除', run: () => void o.update({ rules: o.settings().rules.filter((_, k) => k !== i) }) },
      ]),
    )
    return h(
      'div',
      { class: 'rule-row' },
      sw,
      h('span', { class: 'rule-host', title: r.host }, r.host),
      h(
        'span',
        { class: 'rule-change mono', title: `${r.find} → ${r.replace}` },
        r.find,
        h('span', { class: 'rule-arrow' }, ' → '),
        r.replace || h('span', { class: 'rule-none' }, 'なし'),
      ),
      more,
    )
  }

  const renderCheck = () => {
    const url = checkInput.value.trim()
    if (!url) {
      replace(checkResult)
      return
    }
    const got = rewrite(url, o.settings().rules)
    replace(checkResult, got ? result(got, true) : note('一致する規則がありません'))
  }
  checkInput.addEventListener('input', renderCheck)

  const el = h(
    'main',
    { class: 'page' },
    o.head('URL の書き換え規則', addBtn),
    formSlot,
    table,
    h('label', { class: 'section-title check-title', for: checkInput.id }, '確認'),
    checkInput,
    checkResult,
  )

  const render = () => {
    const rules = o.settings().rules
    replace(
      table,
      rules.length
        ? [
            h('div', { class: 'rule-row rule-head' }, h('span'), h('span', {}, '対象'), h('span', {}, '書き換え'), h('span')),
            ...rules.map(ruleRow),
          ]
        : h('div', { class: 'empty' }, '規則はまだありません'),
    )
    renderCheck()
  }
  return { el, render }
}
