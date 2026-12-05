import { extract } from './clip/extract.ts'
import { setupBand } from './content/band.ts'
import { setupMedia } from './content/media.ts'
import { toggleReader } from './content/reader.ts'
import { removeRoot } from './content/root.ts'
import { showToast } from './content/toast.ts'
import { fetchData } from './lib/fetch.ts'
import { type TabRequest, answer } from './lib/messages.ts'
import { DEFAULTS, type Settings, load, watch } from './lib/settings.ts'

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

let settings: Settings = DEFAULTS
const get = () => settings
watch((s) => {
  settings = s
})
void load().then((s) => {
  settings = s
})

async function reply(m: TabRequest): Promise<unknown> {
  switch (m.type) {
    case 'fetch':
      return fetchData(m.url, m.limit)
    case 'extract':
      return extract(document)
    case 'reader':
      toggleReader()
      return null
    case 'toast':
      showToast(m.toast)
      return null
  }
}

answer((msg) => (signal.aborted ? undefined : reply(msg as TabRequest)))

setupBand(get, signal)
setupMedia(get, signal)
