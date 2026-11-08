import { addStyle, h, icon, replace } from './lib/dom.ts'
import { type Broadcast, type Status, ask, errorText } from './lib/messages.ts'
import { openPlaceMenu } from './lib/menu.ts'
import { type Place, type Places, placeName } from './lib/places.ts'
import { load as loadSettings } from './lib/settings.ts'
import { NOT_REGISTERED, STATE_COLOR, STATE_LABEL, WAITING_HINT } from './lib/status.ts'
import { tagField } from './lib/tags.ts'
import popupCss from './styles/popup.css'
import tokensCss from './styles/tokens.css'
import uiCss from './styles/ui.css'

addStyle(document, tokensCss, uiCss, popupCss)

const sentence = (s: string) => (/[。.!?！？]$/.test(s) ? s : `${s}。`)

async function main() {
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true })
  const settings = await loadSettings()
  let place: Place = settings.place
  let tags = [...settings.tags]
  let lib: Places | undefined
  let status: Status = { state: 'connecting' }

  const saveable = !!tab?.id && /^https?:/i.test(tab.url ?? '')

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
  readerBtn.disabled = !tab?.id || !/^(https?|file):/i.test(tab.url ?? '')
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
  placeBtn.addEventListener('click', () => {
    if (!lib) return
    openPlaceMenu({
      lib,
      anchor: placeBtn,
      current: place,
      mode: 'drill',
      onPick: (p) => {
        place = p
        renderPlace()
      },
    })
  })
  const renderPlace = () => {
    replace(placeIcon, icon(place.group ? 'group' : place.project ? 'project' : 'none', 14, { stroke: 2 }))
    placeValue.textContent = placeName(lib, place) || settings.placeLabel
    placeBtn.disabled = !lib
  }

  const tagsField = tagField({
    value: tags,
    variant: 'chips',
    suggestions: () => lib?.tags ?? [],
    onChange: (t) => {
      tags = t
    },
  })

  const clip = async (mode: 'url' | 'markdown') => {
    if (!tab?.id) return
    try {
      await ask({ type: 'clip', mode, tabId: tab.id, place, tags })
      window.close()
    } catch (e) {
      renderError(errorText(e))
    }
  }
  const card = (mode: 'url' | 'markdown', name: string, sub: string) => {
    const b = h(
      'button',
      { type: 'button', class: 'card' },
      icon(mode === 'url' ? 'link' : 'note', 20, { stroke: 1.5, class: 'card-icon' }),
      h('span', { class: 'card-text' }, h('span', { class: 'card-name' }, name), h('span', { class: 'card-sub' }, sub)),
    )
    b.addEventListener('click', () => void clip(mode))
    return b
  }
  const urlCard = card('url', 'URL で保存', 'ショートカット（.url）')
  const mdCard = card('markdown', 'Markdown で保存', '本文を抽出したノート')
  const actions = h('section', { class: 'actions' }, urlCard, mdCard)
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
    notice,
    h('footer', { class: 'bottom' }, dot, stateLabel, openBtn),
  )

  function renderError(message: string, title = '保存に失敗しました') {
    replace(
      notice,
      h(
        'div',
        { class: 'notice notice-danger' },
        h('div', { class: 'notice-title' }, icon('alert'), title),
        h('div', { class: 'notice-text' }, sentence(message)),
      ),
    )
  }

  function renderStatus() {
    const s = status.state
    dot.style.background = STATE_COLOR[s]
    stateLabel.textContent = STATE_LABEL[s]
    const ready = s === 'connected'
    urlCard.disabled = !ready || !saveable
    mdCard.disabled = !ready || !saveable
    openBtn.disabled = s === 'offline' && !!status.unregistered
    actions.hidden = s === 'waiting' || s === 'offline'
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
      const copy = h('button', { type: 'button', class: 'btn' }, icon('copy', 14, { stroke: 2 }), '拡張機能 ID をコピー')
      copy.addEventListener('click', async () => {
        await navigator.clipboard.writeText(browser.runtime.id)
        replace(copy, icon('check', 14, { stroke: 2 }), 'コピーしました')
      })
      replace(
        notice,
        h(
          'div',
          { class: 'notice notice-danger' },
          h('div', { class: 'notice-title' }, icon('alert'), 'Patchouli に接続できません'),
          h('div', { class: 'notice-text' }, status.unregistered ? NOT_REGISTERED : sentence(status.error ?? '')),
          status.unregistered && copy,
        ),
      )
    } else {
      replace(notice)
    }
  }

  const loadPlaces = async () => {
    try {
      lib = await ask({ type: 'places' })
    } catch {
      lib = undefined
    }
    renderPlace()
  }

  const onStatus = (s: Status) => {
    const was = status.state
    status = s
    renderStatus()
    if (s.state === 'connected' && (was !== 'connected' || !lib)) void loadPlaces()
  }

  browser.runtime.onMessage.addListener((msg: unknown) => {
    const m = msg as Broadcast
    if (m?.type === 'status-changed') onStatus(m.status)
  })

  renderPlace()
  renderStatus()
  onStatus(await ask({ type: 'status' }))
}

void main()
