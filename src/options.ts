import { addStyle, h, icon, replace } from './lib/dom.ts'
import { type Broadcast, type Status, ask, errorText } from './lib/messages.ts'
import { type PlaceMenuOptions, openPlaceMenu } from './lib/menu.ts'
import { type Library, type Places, describe, iconOfPlace, placeName, samePlace } from './lib/places.ts'
import { MAX_TARGETS, type Settings, type Target, load, save, watch } from './lib/settings.ts'
import { NOT_REGISTERED, STATE_COLOR, STATE_LABEL, WAITING_HINT } from './lib/status.ts'
import { tagField } from './lib/tags.ts'
import optionsCss from './styles/options.css'
import tokensCss from './styles/tokens.css'
import uiCss from './styles/ui.css'

addStyle(document, tokensCss, uiCss, optionsCss)

const plain = (s: string) => s.replace(/。$/, '')

function row(label: HTMLElement, ...controls: (HTMLElement | null)[]) {
  return h('div', { class: 'row' }, h('div', { class: 'row-text' }, label), ...controls)
}

const section = (title: string, ...children: HTMLElement[]) =>
  h('section', { class: 'section' }, h('h2', { class: 'section-title' }, title), ...children)

async function main() {
  let settings: Settings = await load()
  let libraries: Library[] | undefined
  const places = new Map<string, Places>()
  let status: Status = { state: 'connecting' }

  const update = async (patch: Partial<Settings>) => {
    settings = await save(patch)
    render()
  }

  const loadPlaces = async (library: string) => {
    const p = await ask({ type: 'places', library })
    places.set(library, p)
    return p
  }

  // 接続
  const connSub = h('span', { class: 'row-sub' })
  const connDot = h('span', { class: 'dot', 'aria-hidden': 'true' })
  const connLabel = h('span')
  const showError = (e: unknown) => {
    connSub.textContent = plain(errorText(e))
  }
  const openBtn = h('button', { type: 'button', class: 'btn' }, 'Patchouli を開く')
  openBtn.addEventListener('click', () => {
    ask({ type: 'open-app' }).catch(showError)
  })

  const menu = (anchor: HTMLElement, o: Pick<PlaceMenuOptions, 'current' | 'disabledLabel' | 'onPick'>) => {
    if (!libraries) return
    openPlaceMenu({
      ...o,
      libraries,
      load: loadPlaces,
      anchor,
      mode: 'cascade',
      onAllow: () => void ask({ type: 'allow-libraries' }).catch(showError),
    })
  }

  // 既定の保存先
  const placeValue = h('span', { class: 'select-value' })
  const placeBtn = h(
    'button',
    { type: 'button', class: 'select row-control', 'aria-labelledby': 'default-place', 'aria-haspopup': 'menu' },
    placeValue,
    icon('chevronDown', 14, { stroke: 2 }),
  )
  placeBtn.addEventListener('click', () =>
    menu(placeBtn, {
      current: settings.place,
      onPick: (p) => {
        const library = libraries?.find((l) => l.id === p.library)
        void update({ place: p, placeLabel: placeName(library, places.get(p.library)?.folders, p) })
      },
    }),
  )
  const tags = tagField({
    value: settings.tags,
    variant: 'box',
    id: 'default-tag',
    suggestions: () => places.get(settings.place.library)?.tags ?? [],
    onChange: (t) => void update({ tags: t }),
  })
  tags.el.classList.add('row-control')

  // ページ上の表示
  const toggle = (id: string, key: 'band' | 'mediaButton') => {
    const b = h('button', { type: 'button', class: 'switch', role: 'switch', 'aria-labelledby': id })
    b.addEventListener('click', () => void update({ [key]: !settings[key] }))
    return b
  }
  const bandSwitch = toggle('show-band', 'band')
  const mediaSwitch = toggle('show-media', 'mediaButton')

  // Markdown で保存するときの画像・動画・音声
  const MODES = [
    ['download', '取り込む'],
    ['html', 'HTML のまま'],
  ] as const
  const mediaChoices = (['image', 'video', 'audio'] as const).map((kind) => {
    const buttons = MODES.map(([mode, label]) => {
      const b = h('button', { type: 'button', class: 'segment', role: 'radio' }, label)
      b.addEventListener('click', () => void update({ clipMedia: { ...settings.clipMedia, [kind]: mode } }))
      return { mode, b }
    })
    const el = h('div', { class: 'segments', role: 'radiogroup', 'aria-labelledby': `clip-${kind}` }, buttons.map((x) => x.b))
    const sync = () => {
      for (const x of buttons) x.b.setAttribute('aria-checked', String(settings.clipMedia[kind] === x.mode))
    }
    return { kind, el, sync }
  })
  const MEDIA_LABEL = { image: '画像', video: '動画', audio: '音声' }

  // ダウンロード。Cookie を読む権限は、オンにしたときにだけ求める
  const FETCHERS = [
    ['browser', 'ブラウザ'],
    ['patchouli', 'Patchouli'],
  ] as const
  const fetchButtons = FETCHERS.map(([value, label]) => {
    const b = h('button', { type: 'button', class: 'segment', role: 'radio' }, label)
    b.addEventListener('click', () => void update({ fetchWith: value }))
    return { value, b }
  })
  const fetchChoice = h(
    'div',
    { class: 'segments', role: 'radiogroup', 'aria-labelledby': 'fetch-with' },
    fetchButtons.map((x) => x.b),
  )
  const cookieSwitch = h('button', { type: 'button', class: 'switch', role: 'switch', 'aria-labelledby': 'send-cookies' })
  cookieSwitch.addEventListener('click', async () => {
    if (settings.sendCookies) {
      await update({ sendCookies: false })
      return
    }
    if (await browser.permissions.request({ permissions: ['cookies'] })) await update({ sendCookies: true })
  })
  const cookieRow = row(h('span', { class: 'row-label', id: 'send-cookies' }, 'Cookie を送信'), cookieSwitch)

  // 帯の登録先
  const targetList = h('div', { class: 'targets' })
  const addBtn = h(
    'button',
    { type: 'button', class: 'btn', 'aria-haspopup': 'menu' },
    icon('plus', 14, { stroke: 2 }),
    '登録先を追加',
  )
  const addNote = h('span', { class: 'add-note' })
  addBtn.addEventListener('click', () =>
    menu(addBtn, {
      disabledLabel: (p) => (settings.targets.some((t) => samePlace(t, p)) ? '登録済み' : undefined),
      onPick: (p) => {
        const library = libraries?.find((l) => l.id === p.library)
        if (!library || settings.targets.length >= MAX_TARGETS) return
        const t: Target = { ...p, ...describe(library, places.get(p.library)?.folders ?? [], p) }
        void update({ targets: [...settings.targets, t] })
      },
    }),
  )
  const targetsSection = h(
    'section',
    { class: 'section targets-section' },
    h('h2', { class: 'section-title' }, '帯の登録先'),
    targetList,
    h('div', { class: 'add' }, addBtn, addNote),
  )

  document.body.append(
    h(
      'main',
      { class: 'page' },
      h('h1', { class: 'title' }, 'Web クリッパー'),
      section(
        '接続',
        h(
          'div',
          { class: 'row' },
          h('div', { class: 'row-text' }, h('span', { class: 'row-label' }, 'Patchouli'), connSub),
          h('span', { class: 'state' }, connDot, connLabel),
          openBtn,
        ),
      ),
      section(
        '既定の保存先',
        row(h('span', { class: 'row-label', id: 'default-place' }, '保存先'), placeBtn),
        row(h('label', { class: 'row-label', for: 'default-tag' }, 'タグ'), tags.el),
      ),
      section(
        'ページ上の表示',
        row(h('span', { class: 'row-label', id: 'show-band' }, 'ドラッグ中の帯'), bandSwitch),
        row(h('span', { class: 'row-label', id: 'show-media' }, '音声・動画の保存ボタン'), mediaSwitch),
      ),
      section(
        'Markdown で保存',
        ...mediaChoices.map((c) => row(h('span', { class: 'row-label', id: `clip-${c.kind}` }, MEDIA_LABEL[c.kind]), c.el)),
      ),
      section(
        'ダウンロード',
        row(h('span', { class: 'row-label', id: 'fetch-with' }, 'ファイルの取得方法'), fetchChoice),
        cookieRow,
      ),
      targetsSection,
    ),
  )

  let dragFrom = -1

  const move = (from: number, to: number) => {
    const list = [...settings.targets]
    const [t] = list.splice(from, 1)
    if (!t) return
    list.splice(to, 0, t)
    void update({ targets: list })
  }

  function targetRow(t: Target, i: number) {
    const grip = h(
      'button',
      { type: 'button', class: 'grip', 'aria-label': `「${t.name}」の並び順を変更` },
      icon('grip', 16),
    )
    grip.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowUp' && i > 0) move(i, i - 1)
      else if (e.key === 'ArrowDown' && i < settings.targets.length - 1) move(i, i + 1)
      else return
      e.preventDefault()
      requestAnimationFrame(() => targetList.querySelectorAll<HTMLButtonElement>('.grip')[e.key === 'ArrowUp' ? i - 1 : i + 1]?.focus())
    })
    const remove = h(
      'button',
      { type: 'button', class: 'icon-btn', 'aria-label': `「${t.name}」を登録先から削除` },
      icon('x', 16),
    )
    remove.addEventListener('click', () => void update({ targets: settings.targets.filter((_, k) => k !== i) }))
    const el = h(
      'div',
      { class: 'target', draggable: 'true' },
      grip,
      h('span', { class: 'target-icon', 'aria-hidden': 'true' }, icon(iconOfPlace(t), 16)),
      h(
        'div',
        { class: 'target-text' },
        h('span', { class: 'target-name' }, t.name),
        t.sub && h('span', { class: 'target-sub' }, t.sub),
      ),
      remove,
    )
    el.addEventListener('dragstart', (e) => {
      dragFrom = i
      e.dataTransfer?.setData('text/plain', t.name)
      if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move'
      el.classList.add('dragging')
    })
    el.addEventListener('dragend', () => {
      dragFrom = -1
      el.classList.remove('dragging')
      for (const x of targetList.children) x.classList.remove('before', 'after')
    })
    el.addEventListener('dragover', (e) => {
      if (dragFrom < 0) return
      e.preventDefault()
      const r = el.getBoundingClientRect()
      const after = e.clientY > r.top + r.height / 2
      for (const x of targetList.children) x.classList.remove('before', 'after')
      el.classList.add(after ? 'after' : 'before')
    })
    el.addEventListener('drop', (e) => {
      if (dragFrom < 0) return
      e.preventDefault()
      const after = el.classList.contains('after')
      let to = after ? i + 1 : i
      if (dragFrom < to) to -= 1
      if (to !== dragFrom) move(dragFrom, to)
    })
    return el
  }

  function renderStatus() {
    const s = status.state
    connDot.style.background = STATE_COLOR[s]
    connLabel.textContent = STATE_LABEL[s]
    openBtn.disabled = s === 'offline' && !!status.unregistered
    connSub.textContent =
      s === 'waiting'
        ? plain(WAITING_HINT)
        : s === 'offline'
          ? plain(status.unregistered ? NOT_REGISTERED : (status.error ?? ''))
          : ''
  }

  function render() {
    const p = settings.place
    const library = libraries?.find((l) => l.id === p.library)
    placeValue.textContent = !p.library
      ? '未選択'
      : placeName(library, places.get(p.library)?.folders, p) || settings.placeLabel
    placeBtn.disabled = !libraries
    tags.set(settings.tags)
    bandSwitch.setAttribute('aria-checked', String(settings.band))
    mediaSwitch.setAttribute('aria-checked', String(settings.mediaButton))
    for (const x of fetchButtons) x.b.setAttribute('aria-checked', String(settings.fetchWith === x.value))
    cookieSwitch.setAttribute('aria-checked', String(settings.sendCookies))
    cookieRow.classList.toggle('off', settings.fetchWith !== 'patchouli')
    cookieRow.inert = settings.fetchWith !== 'patchouli'
    for (const c of mediaChoices) c.sync()
    targetsSection.classList.toggle('off', !settings.band)
    targetsSection.inert = !settings.band
    replace(targetList, settings.targets.map(targetRow))
    const full = settings.targets.length >= MAX_TARGETS
    addBtn.disabled = !libraries || full
    addNote.textContent = full ? `登録できるのは ${MAX_TARGETS} 件までです` : ''
  }

  /** 既定の保存先のライブラリのフォルダとタグも読む。鍵の開いていない秘匿ライブラリは、ロックの解除を求めることになるので読まない。 */
  const refresh = async () => {
    try {
      libraries = await ask({ type: 'libraries' })
    } catch (e) {
      libraries = undefined
      showError(e)
    }
    render()
    const library = libraries?.find((l) => l.id === settings.place.library)
    if (library && !library.locked) {
      await loadPlaces(library.id).catch(() => {})
      render()
    }
  }

  const onStatus = (s: Status) => {
    const was = status.state
    status = s
    renderStatus()
    if (s.state === 'connected' && was !== 'connected') void refresh()
  }

  browser.runtime.onMessage.addListener((msg: unknown) => {
    const m = msg as Broadcast
    if (m?.type === 'status-changed') onStatus(m.status)
    else if (m?.type === 'libraries-changed') void refresh()
  })
  watch((s) => {
    settings = s
    render()
  })
  addEventListener('focus', () => {
    ask({ type: 'status' }).then(onStatus, () => {})
  })

  render()
  renderStatus()
  onStatus(await ask({ type: 'status' }))
}

void main()
