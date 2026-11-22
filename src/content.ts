import { extract } from './clip/extract.ts'
import { setupBand } from './content/band.ts'
import { setupMedia } from './content/media.ts'
import { toggleReader } from './content/reader.ts'
import { showToast } from './content/toast.ts'
import { fetchData } from './lib/fetch.ts'
import type { TabRequest } from './lib/messages.ts'
import { DEFAULTS, type Settings, load, watch } from './lib/settings.ts'

// 開いていたページにあとから読み込むと、2 回目になることがある
const flag = window as unknown as { __patchouliClipper?: boolean }

if (!flag.__patchouliClipper) {
  flag.__patchouliClipper = true
  let settings: Settings = DEFAULTS
  const get = () => settings
  watch((s) => {
    settings = s
  })
  void load().then((s) => {
    settings = s
  })

  browser.runtime.onMessage.addListener((msg: unknown) => {
    const m = msg as TabRequest
    if (m?.type === 'fetch') return fetchData(m.url, m.limit)
    if (m?.type === 'extract') return Promise.resolve(extract(document))
    if (m?.type === 'reader') {
      toggleReader()
      return Promise.resolve(null)
    }
    if (m?.type === 'toast') {
      showToast(m.toast)
      return Promise.resolve(null)
    }
    return undefined
  })

  setupBand(get)
  setupMedia(get)
}
