import type { Rect } from '../lib/messages.ts'

const clamp = (v: number, max: number) => Math.min(Math.max(v, 0), max)

/** タブの表示範囲を撮影し、rect の範囲を切り抜いた PNG を返す。rect は CSS ピクセルなので、dpr を掛けて画像の上の位置にする。 */
export async function capture(windowId: number | undefined, rect: Rect | null, dpr: number): Promise<Uint8Array> {
  const shown = await browser.tabs.captureVisibleTab(windowId ?? browser.windows.WINDOW_ID_CURRENT, { format: 'png' })
  const shot = await (await fetch(shown)).blob()
  if (!rect) return new Uint8Array(await shot.arrayBuffer())
  const bmp = await createImageBitmap(shot)
  try {
    const x = clamp(Math.round(rect.x * dpr), bmp.width)
    const y = clamp(Math.round(rect.y * dpr), bmp.height)
    const w = clamp(Math.round((rect.x + rect.width) * dpr), bmp.width) - x
    const h = clamp(Math.round((rect.y + rect.height) * dpr), bmp.height) - y
    if (w < 1 || h < 1) throw new Error('撮影する範囲が表示範囲の外にあります')
    const canvas = new OffscreenCanvas(w, h)
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('撮影した画像を切り抜けません')
    ctx.drawImage(bmp, x, y, w, h, 0, 0, w, h)
    return new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer())
  } finally {
    bmp.close()
  }
}
