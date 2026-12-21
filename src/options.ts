import { addStyle, h, icon, replace } from './lib/dom.ts'
import { type Broadcast, type Status, ask, errorText } from './lib/messages.ts'
import { type PlaceMenuOptions, openPlaceMenu } from './lib/menu.ts'
import { type Library, type Place, type Places, describe, iconOfPlace, placeName, samePlace } from './lib/places.ts'
import {
  MAX_TARGETS,
  PLACE_KINDS,
  type PlaceKind,
  type Settings,
  type Target,
  load,
  restore,
  save,
  watch,
} from './lib/settings.ts'
import { NOT_REGISTERED, STATE_COLOR, STATE_LABEL, WAITING_HINT } from './lib/status.ts'
import { tagField } from './lib/tags.ts'
import { rulesPage } from './options/rules.ts'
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

/** 選択肢を並べた切り替え。sync で今の値に合わせる。 */
function choice<T extends string>(labelId: string, options: readonly (readonly [T, string])[], pick: (v: T) => void) {
  const buttons = options.map(([value, label]) => {
    const b = h('button', { type: 'button', class: 'segment', role: 'radio' }, label)
    b.addEventListener('click', () => pick(value))
    return { value, b }
  })
  const el = h('div', { class: 'segments', role: 'radiogroup', 'aria-labelledby': labelId }, buttons.map((x) => x.b))
  const sync = (current: T) => {
    for (const x of buttons) x.b.setAttribute('aria-checked', String(current === x.value))
  }
  return { el, sync }
}

const SETTINGS_FILE = 'patchouli-clipper-settings.json'

const KIND_LABEL: Record<PlaceKind, string> = {
  url: 'URL',
  image: '画像',
  video: '動画',
  audio: '音声',
  note: 'ノート',
  shot: 'スクリーンショット',
}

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

  // 設定の書き出しと読み込み
  const importError = h('div', { class: 'import-error', role: 'alert' })
  const exportBtn = h('button', { type: 'button', class: 'btn' }, '設定をエクスポート')
  exportBtn.addEventListener('click', () => {
    const url = URL.createObjectURL(new Blob([`${JSON.stringify(settings, null, 2)}\n`], { type: 'application/json' }))
    const a = h('a', { href: url, download: SETTINGS_FILE, hidden: true })
    document.body.append(a)
    a.click()
    a.remove()
    setTimeout(() => URL.revokeObjectURL(url), 60_000)
  })
  const fileInput = h('input', { type: 'file', accept: '.json,application/json', hidden: true })
  const importBtn = h('button', { type: 'button', class: 'btn' }, '設定をインポート')
  importBtn.addEventListener('click', () => fileInput.click())
  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0]
    fileInput.value = ''
    if (!file) return
    try {
      let v: unknown
      try {
        v = JSON.parse(await file.text())
      } catch {
        throw new Error('JSON の形式が正しくありません')
      }
      if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new Error('形式が正しくありません')
      // Cookie を送るには、この環境のブラウザとコアの許可が要るので、今の値のままにする
      settings = await restore({ ...v, sendCookies: settings.sendCookies })
      importError.textContent = ''
      render()
    } catch (e) {
      importError.textContent = `設定のインポートに失敗しました：${plain(errorText(e))}`
    }
  })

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

  const menu = (anchor: HTMLElement, o: Pick<PlaceMenuOptions, 'current' | 'disabledLabel' | 'onPick' | 'reset'>) => {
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
  const nameOf = (p: Place) => {
    const library = libraries?.find((l) => l.id === p.library)
    return placeName(library, places.get(p.library)?.folders, p)
  }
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
      onPick: (p) => void update({ place: p, placeLabel: nameOf(p) }),
    }),
  )
  // 種類ごとの保存先。選ばない種類は既定の保存先に入れる
  const kindRows = PLACE_KINDS.map((kind) => {
    const value = h('span', { class: 'select-value' })
    const btn = h(
      'button',
      { type: 'button', class: 'select row-control', 'aria-labelledby': `place-${kind}`, 'aria-haspopup': 'menu' },
      value,
      icon('chevronDown', 14, { stroke: 2 }),
    )
    btn.addEventListener('click', () => {
      const { [kind]: current, ...rest } = settings.kindPlaces
      menu(btn, {
        current,
        reset: { label: '既定と同じ', current: !current, run: () => void update({ kindPlaces: rest }) },
        onPick: (p) => void update({ kindPlaces: { ...settings.kindPlaces, [kind]: { ...p, label: nameOf(p) } } }),
      })
    })
    const sync = () => {
      const p = settings.kindPlaces[kind]
      value.textContent = p ? nameOf(p) || p.label : '既定と同じ'
      value.classList.toggle('select-default', !p)
      btn.disabled = !libraries
    }
    return { el: row(h('span', { class: 'row-label', id: `place-${kind}` }, KIND_LABEL[kind]), btn), sync }
  })
  const tags = tagField({
    value: settings.tags,
    variant: 'box',
    id: 'default-tag',
    suggestions: () => places.get(settings.place.library)?.tags ?? [],
    onChange: (t) => void update({ tags: t }),
  })
  tags.el.classList.add('row-control')

  const toggle = (id: string, key: 'band' | 'mediaButton' | 'saveWindow') => {
    const b = h('button', { type: 'button', class: 'switch', role: 'switch', 'aria-labelledby': id })
    b.addEventListener('click', () => void update({ [key]: !settings[key] }))
    return { b, sync: () => b.setAttribute('aria-checked', String(settings[key])) }
  }

  // 保存
  const saveWindowSwitch = toggle('save-window', 'saveWindow')
  const duplicateChoice = choice(
    'duplicate',
    [
      ['use', '既存を使用'],
      ['both', '両方を保存'],
      ['skip', 'スキップ'],
    ],
    (v) => void update({ duplicate: v }),
  )
  const tracking = tagField({
    value: settings.trackingParams,
    variant: 'box',
    id: 'tracking-params',
    noun: 'パラメーター',
    suggestions: () => [],
    onChange: (t) => void update({ trackingParams: t }),
  })
  tracking.el.classList.add('row-control')

  // ページ上の表示
  const bandSwitch = toggle('show-band', 'band')
  const mediaSwitch = toggle('show-media', 'mediaButton')

  /** 件数と、一覧を開く「編集」の行 */
  const countRow = (id: string, label: string, sub: SubPage) => {
    const count = h('span', { class: 'count' })
    const edit = h('button', { type: 'button', class: 'btn', 'aria-label': `${label}を編集` }, '編集')
    edit.addEventListener('click', () => openSub(sub, edit))
    return {
      el: row(h('span', { class: 'row-label', id }, label), count, edit),
      set: (n: number, editable = true) => {
        count.textContent = `${n} 件`
        edit.disabled = !editable
      },
    }
  }
  const sitesCount = countRow('hidden-sites', '非表示のサイト', 'sites')

  // Markdown で保存するときの画像・動画・音声
  const mediaChoices = (['image', 'video', 'audio'] as const).map((kind) => ({
    kind,
    ...choice(
      `clip-${kind}`,
      [
        ['download', '取り込む'],
        ['html', 'HTML のまま'],
      ],
      (mode) => void update({ clipMedia: { ...settings.clipMedia, [kind]: mode } }),
    ),
  }))
  const MEDIA_LABEL = { image: '画像', video: '動画', audio: '音声' }

  // ダウンロード。Cookie を読む権限は、オンにしたときにだけブラウザとコアに求める
  const fetchChoice = choice(
    'fetch-with',
    [
      ['browser', 'ブラウザ'],
      ['patchouli', 'Patchouli'],
    ],
    (v) => void update({ fetchWith: v }),
  )
  const cookieSwitch = h('button', { type: 'button', class: 'switch', role: 'switch', 'aria-labelledby': 'send-cookies' })
  cookieSwitch.addEventListener('click', async () => {
    if (settings.sendCookies) {
      await update({ sendCookies: false })
      return
    }
    if (!(await browser.permissions.request({ permissions: ['cookies'] }))) return
    const allowed = await ask({ type: 'cookie-permission' }).catch((e: unknown) => {
      showError(e)
      return false
    })
    if (allowed) await update({ sendCookies: true })
  })
  const rulesCount = countRow('url-rules', 'URL の書き換え規則', 'rules')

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

  const mainPage = h(
    'main',
    { class: 'page' },
    h('div', { class: 'title-row' }, h('h1', { class: 'title' }, 'Web クリッパー'), h('div', { class: 'title-actions' }, exportBtn, importBtn)),
    importError,
    fileInput,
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
      ...kindRows.map((r) => r.el),
      row(h('label', { class: 'row-label', for: 'default-tag' }, 'タグ'), tags.el),
    ),
    section(
      '保存',
      row(h('span', { class: 'row-label', id: 'save-window' }, '保存時のウィンドウ'), saveWindowSwitch.b),
      row(h('span', { class: 'row-label', id: 'duplicate' }, '重複時の動作'), duplicateChoice.el),
      row(h('label', { class: 'row-label', for: 'tracking-params' }, '除外する URL パラメーター'), tracking.el),
    ),
    section(
      'ページ上の表示',
      row(h('span', { class: 'row-label', id: 'show-band' }, 'ドラッグ中の帯'), bandSwitch.b),
      row(h('span', { class: 'row-label', id: 'show-media' }, '音声・動画の保存ボタン'), mediaSwitch.b),
      sitesCount.el,
    ),
    section(
      'Markdown で保存',
      ...mediaChoices.map((c) => row(h('span', { class: 'row-label', id: `clip-${c.kind}` }, MEDIA_LABEL[c.kind]), c.el)),
    ),
    section(
      'ダウンロード',
      row(h('span', { class: 'row-label', id: 'fetch-with' }, 'ファイルの取得方法'), fetchChoice.el),
      row(h('span', { class: 'row-label', id: 'send-cookies' }, 'Cookie を送信'), cookieSwitch),
      rulesCount.el,
    ),
    targetsSection,
  )

  // 一覧を開く画面。履歴に積み、ブラウザの「戻る」でも戻れるようにする
  const subHead = (title: string, ...actions: HTMLElement[]) => {
    const back = h('button', { type: 'button', class: 'icon-btn back', 'aria-label': '戻る' }, icon('chevronLeft', 18))
    back.addEventListener('click', () => goBack())
    return h('div', { class: 'title-row' }, back, h('h1', { class: 'title' }, title), h('div', { class: 'title-actions' }, actions))
  }

  const sitesList = h('div', { class: 'sites' })
  const sitesPage = h('main', { class: 'page' }, subHead('非表示のサイト'), sitesList)
  const rules = rulesPage({ head: subHead, settings: () => settings, update })

  type SubPage = 'sites' | 'rules'
  const SUBPAGES = new Map<string, HTMLElement>([
    ['sites', sitesPage],
    ['rules', rules.el],
  ])
  let mainScroll = 0
  let opener: HTMLElement | undefined
  const route = () => {
    const page = SUBPAGES.get(location.hash.slice(1))
    mainPage.hidden = !!page
    for (const p of SUBPAGES.values()) p.hidden = p !== page
    if (page) return
    scrollTo(0, mainScroll)
    opener?.focus()
    opener = undefined
  }
  function openSub(sub: SubPage, from: HTMLElement) {
    mainScroll = scrollY
    opener = from
    history.pushState({ sub }, '', `#${sub}`)
    route()
    scrollTo(0, 0)
    SUBPAGES.get(sub)?.querySelector<HTMLElement>('.back')?.focus()
  }
  const goBack = () => {
    if ((history.state as { sub?: string } | null)?.sub) {
      history.back()
      return
    }
    history.replaceState(null, '', location.pathname + location.search)
    route()
  }
  addEventListener('popstate', route)

  document.body.append(mainPage, sitesPage, rules.el)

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

  function siteRow(host: string) {
    const remove = h('button', { type: 'button', class: 'icon-btn', 'aria-label': `「${host}」の非表示を解除` }, icon('x', 16))
    remove.addEventListener('click', () => void update({ hiddenSites: settings.hiddenSites.filter((x) => x !== host) }))
    return h(
      'div',
      { class: 'row site-row' },
      h('span', { class: 'site-icon', 'aria-hidden': 'true' }, icon('globe', 14)),
      h('span', { class: 'row-label site-host' }, host),
      remove,
    )
  }

  function renderStatus() {
    const s = status.state
    connDot.style.background = STATE_COLOR[s]
    connLabel.textContent = STATE_LABEL[s]
    openBtn.disabled = s === 'offline' && status.stage === 'install'
    connSub.textContent =
      s === 'waiting'
        ? plain(WAITING_HINT)
        : s === 'offline'
          ? plain(status.stage === 'install' ? NOT_REGISTERED : (status.error ?? ''))
          : ''
  }

  function render() {
    const p = settings.place
    placeValue.textContent = !p.library ? '未選択' : nameOf(p) || settings.placeLabel
    placeBtn.disabled = !libraries
    for (const r of kindRows) r.sync()
    tags.set(settings.tags)
    saveWindowSwitch.sync()
    duplicateChoice.sync(settings.duplicate)
    tracking.set(settings.trackingParams)
    bandSwitch.sync()
    mediaSwitch.sync()
    sitesCount.set(settings.hiddenSites.length, settings.hiddenSites.length > 0)
    for (const c of mediaChoices) c.sync(settings.clipMedia[c.kind])
    fetchChoice.sync(settings.fetchWith)
    cookieSwitch.setAttribute('aria-checked', String(settings.sendCookies))
    rulesCount.set(settings.rules.length)
    targetsSection.classList.toggle('off', !settings.band)
    targetsSection.inert = !settings.band
    replace(targetList, settings.targets.map(targetRow))
    const full = settings.targets.length >= MAX_TARGETS
    addBtn.disabled = !libraries || full
    addNote.textContent = full ? `登録できるのは ${MAX_TARGETS} 件までです` : ''
    replace(
      sitesList,
      settings.hiddenSites.length ? settings.hiddenSites.map(siteRow) : h('div', { class: 'empty' }, '非表示のサイトはありません'),
    )
    rules.render()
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
    const used = new Set([settings.place, ...Object.values(settings.kindPlaces)].map((p) => p.library))
    const open = libraries?.filter((l) => used.has(l.id) && !l.locked) ?? []
    if (open.length) {
      await Promise.all(open.map((l) => loadPlaces(l.id).catch(() => {})))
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

  route()
  render()
  renderStatus()
  onStatus(await ask({ type: 'status' }))
}

void main()
