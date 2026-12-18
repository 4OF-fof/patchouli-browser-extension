import { h, icon } from '../lib/dom.ts'
import { type Rect, ask } from '../lib/messages.ts'
import { root } from './root.ts'

/** これより小さく囲んだものは、クリックとみなして撮らない。 */
const MIN = 4

let stopOpen: (() => void) | undefined

const frames = (n: number) =>
  new Promise<void>((resolve) => {
    const step = (k: number) => (k > 0 ? requestAnimationFrame(() => step(k - 1)) : resolve())
    step(n)
  })

const clamp = (v: number, max: number) => Math.min(Math.max(v, 0), max)

/** ページに重ねて範囲を囲ませ、離したら撮影して保存する。上の帯から表示範囲を撮ることもでき、Esc でやめる。 */
export function startShot(signal: AbortSignal) {
  if (stopOpen) return
  const size = h('span', { class: 'shot-size' })
  const box = h('div', { class: 'shot-box', hidden: true }, size)
  const visible = h('button', { type: 'button', class: 'btn' }, '表示範囲を撮影')
  const cancel = h(
    'button',
    { type: 'button', class: 'icon-btn', 'aria-label': 'キャンセル', title: 'キャンセル（Esc）' },
    icon('x', 16, { stroke: 2 }),
  )
  const bar = h('div', { class: 'shot-bar' }, visible, cancel)
  const overlay = h('div', { class: 'shot', role: 'dialog', 'aria-label': '範囲を選択して撮影', tabindex: '-1' }, box, bar)
  let start: { x: number; y: number } | undefined
  let rect: Rect | undefined

  const stop = () => {
    overlay.remove()
    removeEventListener('keydown', onKey, true)
    signal.removeEventListener('abort', stop)
    stopOpen = undefined
  }

  // 重ねたものが写らないよう、消して描き直されてから撮る
  const take = async (r: Rect | null) => {
    stop()
    await frames(2)
    void ask({ type: 'capture', rect: r, dpr: devicePixelRatio }).catch(() => {})
  }

  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Escape') return
    e.preventDefault()
    e.stopPropagation()
    stop()
  }

  const update = (e: PointerEvent) => {
    if (!start) return
    const x = clamp(e.clientX, innerWidth)
    const y = clamp(e.clientY, innerHeight)
    rect = { x: Math.min(start.x, x), y: Math.min(start.y, y), width: Math.abs(x - start.x), height: Math.abs(y - start.y) }
    overlay.classList.add('drag')
    box.hidden = false
    box.style.left = `${rect.x}px`
    box.style.top = `${rect.y}px`
    box.style.width = `${rect.width}px`
    box.style.height = `${rect.height}px`
    size.textContent = `${Math.round(rect.width * devicePixelRatio)} × ${Math.round(rect.height * devicePixelRatio)}`
    size.classList.toggle('inside', rect.y + rect.height + 32 > innerHeight)
  }

  overlay.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || bar.contains(e.target as Node)) return
    e.preventDefault()
    overlay.setPointerCapture(e.pointerId)
    start = { x: clamp(e.clientX, innerWidth), y: clamp(e.clientY, innerHeight) }
    rect = undefined
  })
  overlay.addEventListener('pointermove', update)
  overlay.addEventListener('pointerup', (e) => {
    if (!start) return
    update(e)
    start = undefined
    if (rect && rect.width >= MIN && rect.height >= MIN) {
      void take(rect)
      return
    }
    box.hidden = true
    overlay.classList.remove('drag')
  })
  overlay.addEventListener('wheel', (e) => e.preventDefault(), { passive: false })
  overlay.addEventListener('contextmenu', (e) => e.preventDefault())
  visible.addEventListener('click', () => void take(null))
  cancel.addEventListener('click', stop)

  addEventListener('keydown', onKey, true)
  signal.addEventListener('abort', stop, { once: true })
  stopOpen = stop
  root().append(overlay)
  overlay.focus()
}
