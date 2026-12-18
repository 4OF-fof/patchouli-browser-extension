import { extract } from './clip/extract.ts'
import { setupBand } from './content/band.ts'
import { openBulk } from './content/bulk.ts'
import { cancelAll, cancelFetch, readFetch, startFetch } from './content/fetch.ts'
import { setupMedia } from './content/media.ts'
import { toggleReader } from './content/reader.ts'
import { removeRoot } from './content/root.ts'
import { openSaveWindow } from './content/save.ts'
import { startShot } from './content/shot.ts'
import { type TabRequest, answer } from './lib/messages.ts'
import { DEFAULTS, type Settings, load, watch } from './lib/settings.ts'
import { shownOf, sourceOf } from './lib/source.ts'

/**
 * 前に読み込んだものがページに残っていれば止めて引き継ぐ。開いていたページにあとから読み込むと 2 回目になることがあり、
 * Chrome は拡張機能を更新しても前の版をページに残す。前の版とは変数を共有できないことがあるので、ページのイベントで知らせる。
 */
const STOP = 'patchouli-clipper-stop'
document.dispatchEvent(new Event(STOP))
const life = new AbortController()
const { signal } = life
document.addEventListener(STOP, () => life.abort(), { once: true })
signal.addEventListener('abort', removeRoot)
signal.addEventListener('abort', cancelAll)

let settings: Settings = DEFAULTS
const get = () => settings
watch((s) => {
  settings = s
})
void load().then((s) => {
  settings = s
})

/** 右クリックした画像・音声・動画。メニューから保存するときに、表示しているものより大きい候補を探す。 */
let menuTarget: Element | null = null
document.addEventListener(
  'contextmenu',
  (e) => {
    menuTarget =
      e.composedPath().find((n): n is Element => n instanceof HTMLImageElement || n instanceof HTMLMediaElement) ?? null
  },
  { capture: true, signal },
)

async function reply(m: TabRequest): Promise<unknown> {
  switch (m.type) {
    case 'fetch':
      return startFetch(m.id, m.url, m.accept)
    case 'read':
      return readFetch(m.id)
    case 'cancel':
      cancelFetch(m.id)
      return null
    case 'source':
      return menuTarget && shownOf(menuTarget) === m.src ? sourceOf(menuTarget) || null : null
    case 'extract':
      return extract(document)
    case 'reader':
      toggleReader()
      return null
    case 'ping':
      return null
    case 'shot':
      startShot(signal)
      return null
    case 'bulk':
      void openBulk(get, signal)
      return null
    case 'save-window':
      return openSaveWindow(m, signal)
  }
}

answer((msg) => (signal.aborted ? undefined : reply(msg as TabRequest)))

setupBand(get, signal)
setupMedia(get, signal)
