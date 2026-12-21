import { type IconName, addStyle, h, icon, replace } from './lib/dom.ts'
import { type Broadcast, type Stage, type Status, ask, errorText } from './lib/messages.ts'
import { openPlaceMenu } from './lib/menu.ts'
import { type Library, type Place, type Places, iconOfPlace, placeName, samePlace } from './lib/places.ts'
import { isHidden, load as loadSettings, placeFor, placeLabelFor, save as saveSettings } from './lib/settings.ts'
import { STATE_COLOR, STATE_LABEL, WAITING_HINT } from './lib/status.ts'
import { tagField } from './lib/tags.ts'
import popupCss from './styles/popup.css'
import tokensCss from './styles/tokens.css'
import uiCss from './styles/ui.css'

addStyle(document, tokensCss, uiCss, popupCss)

const sentence = (s: string) => (/[。.!?！？]$/.test(s) ? s : `${s}。`)

type Mode = 'url' | 'markdown'

const KIND = { url: 'url', markdown: 'note' } as const

const STEPS: [Stage, string][] = [
  ['install', 'Patchouli のインストール'],
  ['start', 'Patchouli の起動'],
  ['allow', 'この拡張機能の許可'],
]

async function main() {
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true })
  let settings = await loadSettings()
  /** URL とノートの既定の保存先が違えば、保存先の欄は「種類ごと」（null）から始める */
  const split = !samePlace(placeFor(settings, 'url'), placeFor(settings, 'note'))
  let place: Place | null = split ? null : placeFor(settings, 'url')
  const target = (mode: Mode) => place ?? placeFor(settings, KIND[mode])
  let tags = [...settings.tags]
  let libraries: Library[] | undefined
  const places = new Map<string, Places>()
  let status: Status = { state: 'connecting' }

  const loadPlaces = async (library: string) => {
    const p = await ask({ type: 'places', library })
    places.set(library, p)
    return p
  }

  const web = !!tab?.id && /^https?:/i.test(tab.url ?? '')
  /** リーダー表示・撮影・一括保存のように、拡張機能がページの中で動けるページ */
  const scriptable = !!tab?.id && /^(https?|file):/i.test(tab.url ?? '')
  const host = web ? new URL(tab?.url ?? '').hostname.replace(/^www\./, '') : ''

  const settingsBtn = h('button', { type: 'button', class: 'icon-btn', 'aria-label': '設定を開く' }, icon('sliders'))
  settingsBtn.addEventListener('click', () => {
    void browser.runtime.openOptionsPage()
    window.close()
  })

  const readerBtn = h(
    'button',
    { type: 'button', class: 'icon-btn', 'aria-label': 'リーダー表示に切り替え（Alt Shift R）', title: 'リーダー表示に切り替え（Alt Shift R）' },
    icon('book'),
  )
  readerBtn.disabled = !scriptable
  readerBtn.addEventListener('click', async () => {
    if (!tab?.id) return
    try {
      await ask({ type: 'reader', tabId: tab.id })
      window.close()
    } catch (e) {
      renderError(errorText(e), 'リーダー表示に失敗しました')
    }
  })

  const placeIcon = h('span', { class: 'select-icon' })
  const placeValue = h('span', { class: 'select-value' })
  const placeBtn = h(
    'button',
    { type: 'button', class: 'select', 'aria-labelledby': 'place-label', 'aria-haspopup': 'menu' },
    placeIcon,
    placeValue,
    icon('chevronDown', 14, { stroke: 2 }),
  )
  const allowLibraries = (title: string) => {
    ask({ type: 'allow-libraries' }).then(
      () => window.close(),
      (e: unknown) => renderError(errorText(e), title),
    )
  }
  placeBtn.addEventListener('click', () => {
    if (!libraries) return
    openPlaceMenu({
      libraries,
      load: loadPlaces,
      anchor: placeBtn,
      ...(place && { current: place }),
      mode: 'drill',
      ...(split && {
        reset: {
          label: '種類ごと',
          current: !place,
          run: () => {
            place = null
            renderPlace()
          },
        },
      }),
      onPick: (p) => {
        place = p
        renderPlace()
      },
      onAllow: () => allowLibraries('Patchouli の表示に失敗しました'),
    })
  })
  /** 保存先の名前。ライブラリを読み込む前は、設定に覚えている名前を使う */
  const nameOf = (p: Place) => {
    const library = libraries?.find((l) => l.id === p.library)
    const stored = Object.values(KIND).find((k) => samePlace(p, placeFor(settings, k)))
    return (
      placeName(library, places.get(p.library)?.folders, p) ||
      (!p.library ? '未選択' : stored ? placeLabelFor(settings, stored) : '')
    )
  }
  const renderPlace = () => {
    replace(placeIcon, place && icon(iconOfPlace(place), 14, { stroke: 2 }))
    placeValue.textContent = place ? nameOf(place) : '種類ごと'
    for (const c of [urlCard, mdCard]) c.sub.textContent = place ? c.text : nameOf(target(c.mode))
    placeBtn.disabled = !libraries
    renderActions()
  }

  const tagsField = tagField({
    value: tags,
    variant: 'chips',
    suggestions: () => [...new Set((['url', 'markdown'] as const).flatMap((m) => places.get(target(m).library)?.tags ?? []))],
    onChange: (t) => {
      tags = t
    },
  })

  const clip = async (mode: Mode) => {
    if (!tab?.id) return
    try {
      await ask({ type: 'clip', mode, tabId: tab.id, place, tags })
      window.close()
    } catch (e) {
      renderError(errorText(e))
    }
  }
  /** 保存の操作。2 行目は、保存先が種類ごとならその保存先、そうでなければ text */
  const card = (mode: Mode, name: string, text: string) => {
    const sub = h('span', { class: 'card-sub' }, text)
    const b = h(
      'button',
      { type: 'button', class: 'card' },
      icon(mode === 'url' ? 'link' : 'note', 20, { stroke: 1.5, class: 'card-icon' }),
      h('span', { class: 'card-text' }, h('span', { class: 'card-name' }, name), sub),
    )
    b.addEventListener('click', () => void clip(mode))
    return { mode, b, sub, text }
  }
  const urlCard = card('url', 'URL で保存', 'ショートカット（.url）')
  const mdCard = card('markdown', 'Markdown で保存', '本文を抽出したノート')
  const actions = h('section', { class: 'actions' }, urlCard.b, mdCard.b)

  // 撮影と一括保存はページの上で続けるので、送ったらすぐに閉じてページに戻す
  const tool = (type: 'shot' | 'bulk', name: IconName, label: string) => {
    const b = h('button', { type: 'button', class: 'tool' }, icon(name, 18, { class: 'tool-icon' }), label)
    b.disabled = !scriptable
    b.addEventListener('click', () => {
      if (!tab?.id) return
      ask({ type, tabId: tab.id }).catch(() => {})
      window.close()
    })
    return b
  }
  const tools = h(
    'section',
    { class: 'tools' },
    tool('shot', 'scan', '範囲を選択して撮影'),
    tool('bulk', 'images', '画像をまとめて保存'),
  )

  const siteSwitch = h('button', { type: 'button', class: 'switch', role: 'switch', 'aria-labelledby': 'site-label' })
  siteSwitch.addEventListener('click', async () => {
    const hidden = isHidden(settings.hiddenSites, host)
    settings = await saveSettings({
      hiddenSites: hidden
        ? settings.hiddenSites.filter((s) => !isHidden([s], host))
        : [...settings.hiddenSites, host],
    })
    renderSite()
  })
  const site = h(
    'section',
    { class: 'site' },
    h('span', { class: 'site-label', id: 'site-label' }, 'このサイトで帯とボタンを表示'),
    siteSwitch,
  )
  const renderSite = () => {
    siteSwitch.setAttribute('aria-checked', String(!isHidden(settings.hiddenSites, host)))
  }

  const notice = h('section', { class: 'notice-wrap' })

  const dot = h('span', { class: 'dot', 'aria-hidden': 'true' })
  const stateLabel = h('span')
  const openBtn = h('button', { type: 'button', class: 'text-btn footer-open' }, 'Patchouli を開く')
  openBtn.addEventListener('click', async () => {
    try {
      await ask({ type: 'open-app' })
      window.close()
    } catch (e) {
      renderError(errorText(e))
    }
  })

  document.body.append(
    h('header', { class: 'top' }, h('span', { class: 'brand' }, 'Patchouli'), h('span', { class: 'top-actions' }, readerBtn, settingsBtn)),
    h(
      'section',
      { class: 'page' },
      h('div', { class: 'page-title' }, tab?.title || tab?.url || ''),
      h('div', { class: 'page-url' }, (tab?.url ?? '').replace(/^https?:\/\//, '')),
    ),
    h(
      'section',
      { class: 'fields' },
      h(
        'div',
        { class: 'field' },
        h('span', { class: 'field-label', id: 'place-label' }, '保存先'),
        placeBtn,
      ),
      h('div', { class: 'field field-top' }, h('span', { class: 'field-label' }, 'タグ'), tagsField.el),
    ),
    actions,
    tools,
    site,
    notice,
    h('footer', { class: 'bottom' }, dot, stateLabel, openBtn),
  )

  function renderError(message: string, title = '保存に失敗しました') {
    replace(
      notice,
      status.state === 'offline' && steps(status.stage ?? 'start', status.error),
      h(
        'div',
        { class: 'notice notice-danger' },
        h('div', { class: 'notice-title' }, icon('alert'), title),
        h('div', { class: 'notice-text' }, sentence(message)),
      ),
    )
  }

  function renderActions() {
    const ready = status.state === 'connected' && web
    for (const c of [urlCard, mdCard]) c.b.disabled = !ready || !target(c.mode).library
  }

  /** 未接続のときの段。止まった段より前は済み、後はまだ確かめていない。 */
  function steps(failed: Stage, error: string | undefined) {
    const at = STEPS.findIndex(([s]) => s === failed)
    const next = (s: Stage) => {
      if (s === 'start') {
        const b = h('button', { type: 'button', class: 'btn' }, 'Patchouli を起動')
        b.addEventListener('click', () => {
          ask({ type: 'open-app' }).then(
            () => window.close(),
            (e: unknown) => renderError(errorText(e), 'Patchouli の起動に失敗しました'),
          )
        })
        return b
      }
      if (s === 'allow') {
        const b = h('button', { type: 'button', class: 'btn' }, '許可を変更')
        b.addEventListener('click', () => allowLibraries('Patchouli の表示に失敗しました'))
        return b
      }
      return null
    }
    return h(
      'div',
      { class: 'steps' },
      STEPS.map(([s, label], i) =>
        i < at
          ? h('div', { class: 'step' }, icon('circleCheck', 16, { class: 'step-ok' }), h('span', {}, label))
          : i === at
            ? h(
                'div',
                { class: 'step step-failed', title: error },
                icon('circleX', 16, { class: 'step-ng' }),
                h('span', {}, label),
                next(s),
              )
            : h('div', { class: 'step step-unknown' }, icon('circle', 16), h('span', {}, label)),
      ),
    )
  }

  function renderStatus() {
    const s = status.state
    dot.style.background = STATE_COLOR[s]
    stateLabel.textContent = STATE_LABEL[s]
    renderActions()
    openBtn.disabled = s === 'offline' && status.stage === 'install'
    const away = s === 'waiting' || s === 'offline'
    actions.hidden = away
    tools.hidden = away
    site.hidden = away || !host
    if (s === 'waiting') {
      replace(
        notice,
        h(
          'div',
          { class: 'notice notice-wait' },
          icon('spinner', 20, { stroke: 1.5, class: 'notice-spin' }),
          h('div', { class: 'notice-title' }, '接続の許可を待っています'),
          h('div', { class: 'notice-text' }, WAITING_HINT),
        ),
      )
    } else if (s === 'offline') {
      replace(notice, steps(status.stage ?? 'start', status.error))
    } else {
      replace(notice)
    }
  }

  /** 保存先のライブラリのフォルダとタグも読む。鍵の開いていない秘匿ライブラリは、ロックの解除を求めることになるので読まない。 */
  const loadLibraries = async () => {
    try {
      libraries = await ask({ type: 'libraries' })
    } catch {
      libraries = undefined
    }
    renderPlace()
    const used = new Set([target('url').library, target('markdown').library])
    const open = libraries?.filter((l) => used.has(l.id) && !l.locked && !places.has(l.id)) ?? []
    if (open.length) {
      await Promise.all(open.map((l) => loadPlaces(l.id).catch(() => {})))
      renderPlace()
    }
  }

  const onStatus = (s: Status) => {
    const was = status.state
    status = s
    renderStatus()
    if (s.state === 'connected' && (was !== 'connected' || !libraries)) void loadLibraries()
  }

  browser.runtime.onMessage.addListener((msg: unknown) => {
    const m = msg as Broadcast
    if (m?.type === 'status-changed') onStatus(m.status)
    else if (m?.type === 'libraries-changed') void loadLibraries()
  })

  renderPlace()
  renderSite()
  renderStatus()
  onStatus(await ask({ type: 'status' }))
}

void main()
