import { h, icon, replace } from '../lib/dom.ts'
import { type Request, ask } from '../lib/messages.ts'
import type { Settings } from '../lib/settings.ts'
import { isOurs, root } from './root.ts'

type State = 'idle' | 'saving' | 'saved'

const INSET = 12
const HIDE_AFTER = 400
const SAVED_FOR = 2000
const MIN_VIDEO = { w: 160, h: 90 }
const MIN_AUDIO = { w: 120, h: 20 }

const srcOf = (el: HTMLMediaElement) =>
  el.currentSrc || el.src || el.querySelector<HTMLSourceElement>('source[src]')?.src || ''

const bigEnough = (el: HTMLMediaElement) => {
  const r = el.getBoundingClientRect()
  const min = el instanceof HTMLVideoElement ? MIN_VIDEO : MIN_AUDIO
  return r.width >= min.w && r.height >= min.h
}

/** 音声・動画のプレーヤーにカーソルを合わせたとき、保存ボタンを出す。 */
export function setupMedia(get: () => Settings, signal: AbortSignal) {
  let btn: HTMLButtonElement | undefined
  let target: HTMLMediaElement | null = null
  let state: State = 'idle'
  let hideTimer: ReturnType<typeof setTimeout> | undefined
  let savedTimer: ReturnType<typeof setTimeout> | undefined
  let frame = 0
  let x = -1
  let y = -1

  const render = () => {
    if (!btn) return
    const label = state === 'saving' ? '保存しています' : state === 'saved' ? '保存しました' : 'Patchouli に保存'
    const glyph =
      state === 'saving'
        ? icon('spinner', 16)
        : state === 'saved'
          ? icon('check', 16, { stroke: 2, class: 'media-ok' })
          : icon('download', 16, { class: 'media-glyph' })
    replace(btn, glyph, label)
  }

  const hide = () => {
    clearTimeout(hideTimer)
    hideTimer = undefined
    btn?.remove()
    btn = undefined
    target = null
  }

  const place = () => {
    if (!btn || !target) return
    const r = target.getBoundingClientRect()
    if (r.bottom < 0 || r.top > innerHeight || r.width === 0) {
      hide()
      return
    }
    if (target instanceof HTMLVideoElement) {
      btn.style.left = `${r.right - INSET}px`
      btn.style.top = `${Math.max(r.top, 0) + INSET}px`
      return
    }
    const w = btn.offsetWidth
    const left = r.right + INSET + w > innerWidth - 8 ? r.right - INSET - w : r.right + INSET
    btn.style.left = `${left}px`
    btn.style.top = `${r.top + r.height / 2}px`
  }

  const stop = (e: Event) => e.stopPropagation()

  const showFor = (el: HTMLMediaElement) => {
    clearTimeout(hideTimer)
    hideTimer = undefined
    if (el === target && btn?.isConnected) {
      place()
      return
    }
    hide()
    target = el
    state = 'idle'
    const video = el instanceof HTMLVideoElement
    btn = h('button', { type: 'button', class: `media ${video ? 'media-video' : 'media-audio'}` })
    for (const t of ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'dblclick']) btn.addEventListener(t, stop)
    btn.addEventListener('click', async (e) => {
      e.preventDefault()
      e.stopPropagation()
      const el = target
      if (!el || state === 'saving') return
      clearTimeout(savedTimer)
      state = 'saving'
      render()
      const req: Request = { type: 'save', item: { kind: video ? 'video' : 'audio', src: srcOf(el) } }
      const ok = await ask(req).catch(() => false)
      if (target !== el) return
      state = ok ? 'saved' : 'idle'
      render()
      if (ok)
        savedTimer = setTimeout(() => {
          state = 'idle'
          render()
        }, SAVED_FOR)
    })
    render()
    root().append(btn)
    place()
  }

  const check = () => {
    frame = 0
    if (!get().mediaButton || document.fullscreenElement) {
      if (btn) hide()
      return
    }
    let found: HTMLMediaElement | null = null
    for (const el of document.elementsFromPoint(x, y)) {
      if (isOurs(el)) {
        found = target
        break
      }
      if (el instanceof HTMLVideoElement || el instanceof HTMLAudioElement) {
        found = el
        break
      }
    }
    if (found && srcOf(found) && bigEnough(found)) showFor(found)
    else if (btn && !hideTimer && state !== 'saving') hideTimer = setTimeout(hide, HIDE_AFTER)
  }

  document.addEventListener(
    'pointermove',
    (e) => {
      x = e.clientX
      y = e.clientY
      frame ||= requestAnimationFrame(check)
    },
    { capture: true, passive: true, signal },
  )
  document.addEventListener('scroll', () => place(), { capture: true, passive: true, signal })
  addEventListener('resize', () => place(), { signal })
  document.addEventListener(
    'fullscreenchange',
    () => {
      if (document.fullscreenElement) hide()
    },
    { signal },
  )
}
