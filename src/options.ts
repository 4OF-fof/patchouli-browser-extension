import { addStyle, h, icon, replace } from './lib/dom.ts'
import { type Broadcast, type LibraryChoice, type Status, ask, errorText } from './lib/messages.ts'
import { openChoiceMenu, openPlaceMenu } from './lib/menu.ts'
import { type Places, ROOT, describe, placeName, samePlace } from './lib/places.ts'
import { MAX_TARGETS, type Settings, type Target, load, save, watch } from './lib/settings.ts'
import { NOT_REGISTERED, STATE_COLOR, STATE_LABEL, WAITING_HINT } from './lib/status.ts'
import { tagField } from './lib/tags.ts'
import optionsCss from './styles/options.css'
import tokensCss from './styles/tokens.css'
import uiCss from './styles/ui.css'

addStyle(document, tokensCss, uiCss, optionsCss)

const plain = (s: string) => s.replace(/。$/, '')

function row(label: HTMLElement | string, sub: HTMLElement | string, ...controls: (HTMLElement | null)[]) {
  return h(
    'div',
    { class: 'row' },
    h(
      'div',
      { class: 'row-text' },
      typeof label === 'string' ? h('span', { class: 'row-label' }, label) : label,
      typeof sub === 'string' ? h('span', { class: 'row-sub' }, sub) : sub,
    ),
    ...controls,
  )
}

const section = (title: string, ...children: HTMLElement[]) =>
  h('section', { class: 'section' }, h('h2', { class: 'section-title' }, title), ...children)

async function main() {
  let settings: Settings = await load()
  let lib: Places | undefined
  let status: Status = { state: 'connecting' }
  let library: string | null = null
  /** つながっているが、保存先のライブラリを使えない理由 */
  let libraryError: string | undefined

  const update = async (patch: Partial<Settings>) => {
    settings = await save(patch)
    render()
  }

  // 接続
  const connSub = h('span', { class: 'row-sub' })
  const connDot = h('span', { class: 'dot', 'aria-hidden': 'true' })
  const connLabel = h('span')
  const openBtn = h('button', { type: 'button', class: 'btn' }, 'Patchouli を開く')
  openBtn.addEventListener('click', () => {
    ask({ type: 'open-app' }).catch((e) => {
      connSub.textContent = plain(errorText(e))
    })
  })

  // 保存先のライブラリ。既定の保存先と帯の登録先はライブラリごとのものなので、変えたら空にする
  const libraryValue = h('span', { class: 'select-value' })
  const libraryBtn = h(
    'button',
    { type: 'button', class: 'select row-control', 'aria-labelledby': 'library', 'aria-haspopup': 'menu' },
    libraryValue,
    icon('chevronDown', 14, { stroke: 2 }),
  )
  libraryBtn.addEventListener('click', async () => {
    let choices: LibraryChoice[]
    try {
      choices = await ask({ type: 'libraries' })
    } catch (e) {
      libraryError = plain(errorText(e))
      renderStatus()
      return
    }
    openChoiceMenu({
      anchor: libraryBtn,
      choices: choices.map((l) => ({ value: l.id, label: l.name, badge: l.current ? '開いています' : undefined })),
      current: settings.library,
      empty: '指定できるライブラリがありません',
      onPick: (id) => {
        if (id === settings.library) return
        const name = choices.find((l) => l.id === id)?.name ?? ''
        lib = undefined
        libraryError = undefined
        void update({ library: id, libraryLabel: name, place: ROOT, placeLabel: 'フォルダなし', targets: [] })
      },
    })
  })

  // 既定の保存先
  const placeValue = h('span', { class: 'select-value' })
  const placeBtn = h(
    'button',
    { type: 'button', class: 'select row-control', 'aria-labelledby': 'default-place', 'aria-haspopup': 'menu' },
    placeValue,
    icon('chevronDown', 14, { stroke: 2 }),
  )
  placeBtn.addEventListener('click', () => {
    if (!lib) return
    openPlaceMenu({
      lib,
      anchor: placeBtn,
      current: settings.place,
      mode: 'cascade',
      onPick: (p) => void update({ place: p, placeLabel: placeName(lib, p) }),
    })
  })
  const tags = tagField({
    value: settings.tags,
    variant: 'box',
    id: 'default-tag',
    suggestions: () => lib?.tags ?? [],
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
  const cookieRow = row(
    h('span', { class: 'row-label', id: 'send-cookies' }, 'ログイン情報を送信'),
    'Patchouli がダウンロードするときに、そのサイトの Cookie を渡します。オフのときは Referer のみを送信します',
    cookieSwitch,
  )

  // 帯の登録先
  const targetList = h('div', { class: 'targets' })
  const addBtn = h(
    'button',
    { type: 'button', class: 'btn', 'aria-haspopup': 'menu' },
    icon('plus', 14, { stroke: 2 }),
    '登録先を追加',
  )
  const addNote = h('span', { class: 'add-note' })
  addBtn.addEventListener('click', () => {
    if (!lib) return
    const current = lib
    openPlaceMenu({
      lib: current,
      anchor: addBtn,
      mode: 'cascade',
      disabledLabel: (p) => (settings.targets.some((t) => samePlace(t, p)) ? '登録済み' : undefined),
      onPick: (p) => {
        if (settings.targets.length >= MAX_TARGETS) return
        const t: Target = { folder: p.folder, ...describe(current, p) }
        void update({ targets: [...settings.targets, t] })
      },
    })
  })
  const targetsSection = h(
    'section',
    { class: 'section targets-section' },
    h('h2', { class: 'section-title section-title-tight' }, '帯の登録先'),
    h(
      'p',
      { class: 'section-desc' },
      'ドラッグ中に表示する帯で、「ここにドロップ」の下に並べる保存先です。ドラッグで並び順を変更できます。',
    ),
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
        row('Patchouli', connSub, h('span', { class: 'state' }, connDot, connLabel), openBtn),
        row(
          h('span', { class: 'row-label', id: 'library' }, 'ライブラリ'),
          '保存先のライブラリです。Patchouli で開いているときだけ保存できます',
          libraryBtn,
        ),
      ),
      section(
        '既定の保存先',
        row(
          h('span', { class: 'row-label', id: 'default-place' }, '保存先'),
          'ポップアップと帯の「ここにドロップ」で使用します',
          placeBtn,
        ),
        row(
          h('label', { class: 'row-label', for: 'default-tag' }, 'タグ'),
          'Web クリッパーで保存した項目に追加します',
          tags.el,
        ),
      ),
      section(
        'ページ上の表示',
        row(
          h('span', { class: 'row-label', id: 'show-band' }, 'ドラッグ中の帯'),
          '画像やリンクをドラッグしたときに、ページの右端に保存用の帯を表示します',
          bandSwitch,
        ),
        row(
          h('span', { class: 'row-label', id: 'show-media' }, '音声・動画の保存ボタン'),
          'プレーヤーにカーソルを合わせたときに、保存ボタンを表示します',
          mediaSwitch,
        ),
      ),
      section(
        'Markdown で保存',
        ...mediaChoices.map((c) =>
          row(
            h('span', { class: 'row-label', id: `clip-${c.kind}` }, MEDIA_LABEL[c.kind]),
            c.kind === 'image'
              ? '取り込むと素材として保存し、ノートに埋め込みます'
              : `HTML のままにすると、ページの${MEDIA_LABEL[c.kind]}をタグのまま本文に残します`,
            c.el,
          ),
        ),
      ),
      section(
        'ダウンロード',
        row(
          h('span', { class: 'row-label', id: 'fetch-with' }, 'ファイルの取得方法'),
          'ブラウザではページと同じログイン状態で画像・音声・動画を取得します（64 MiB まで）。Patchouli では Patchouli がダウンロードします',
          fetchChoice,
        ),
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
      h('span', { class: 'target-icon', 'aria-hidden': 'true' }, icon(t.icon, 16)),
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
      s === 'connected'
        ? libraryError
          ? libraryError
          : library
            ? `ライブラリ「${library}」に接続しています`
            : '接続しています'
        : s === 'waiting'
          ? plain(WAITING_HINT)
          : s === 'offline'
            ? plain(status.unregistered ? NOT_REGISTERED : (status.error ?? ''))
            : '接続しています'
  }

  function render() {
    libraryValue.textContent = settings.libraryLabel || '未選択'
    placeValue.textContent = placeName(lib, settings.place) || settings.placeLabel
    placeBtn.disabled = !lib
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
    addBtn.disabled = !lib || full
    addNote.textContent = full ? `登録できるのは ${MAX_TARGETS} 件までです` : ''
  }

  const refresh = async () => {
    const info = await ask({ type: 'library' }).catch(() => undefined)
    library = info?.name ?? null
    libraryError = info?.error && plain(info.error)
    try {
      lib = info && !info.error ? await ask({ type: 'places' }) : undefined
    } catch {
      // 接続の状態として表示する
    }
    render()
    renderStatus()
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
