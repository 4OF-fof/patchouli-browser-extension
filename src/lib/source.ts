interface Candidate {
  url: string
  w?: number
  x: number
}

function absolute(src: string, base: string): string {
  try {
    return new URL(src, base).href
  } catch {
    return ''
  }
}

/** srcset の候補を読む。URL にはカンマを含められ、記述子の括弧の中のカンマは区切りにならない。 */
function candidates(srcset: string, base: string): Candidate[] {
  const out: Candidate[] = []
  let i = 0
  while (i < srcset.length) {
    while (i < srcset.length && /[\s,]/.test(srcset[i] ?? '')) i++
    if (i >= srcset.length) break
    let j = i
    while (j < srcset.length && !/\s/.test(srcset[j] ?? '')) j++
    let raw = srcset.slice(i, j)
    let desc = ''
    if (raw.endsWith(',')) {
      raw = raw.replace(/,+$/, '')
    } else {
      let k = j
      let depth = 0
      while (k < srcset.length && (srcset[k] !== ',' || depth > 0)) {
        if (srcset[k] === '(') depth++
        else if (srcset[k] === ')') depth--
        k++
      }
      desc = srcset.slice(j, k).trim()
      j = k + 1
    }
    i = j
    const url = absolute(raw, base)
    if (!url) continue
    const w = /^(\d+)w$/i.exec(desc)?.[1]
    const x = /^(\d*\.?\d+)x$/i.exec(desc)?.[1]
    out.push({ url, ...(w && { w: Number(w) }), x: x ? Number(x) : 1 })
  }
  return out
}

/** <picture> では、ブラウザが選んだ <source> の srcset。選んだものが分からなければ <img> の srcset。 */
function chosenSrcset(img: HTMLImageElement): string {
  const shown = img.currentSrc
  const picture = img.parentElement
  if (shown && picture?.tagName === 'PICTURE') {
    for (const s of picture.querySelectorAll(':scope > source[srcset]')) {
      const set = s.getAttribute('srcset') ?? ''
      if (candidates(set, img.baseURI).some((c) => c.url === shown)) return set
    }
  }
  return img.getAttribute('srcset') ?? ''
}

/** srcset の最大の候補。幅の記述子があれば幅で、なければ密度で比べる。w は幅の記述子の値。 */
export function largestImage(img: HTMLImageElement): { url: string; w?: number } {
  const list = candidates(chosenSrcset(img), img.baseURI)
  const byWidth = list.filter((c) => c.w !== undefined)
  if (byWidth.length) return byWidth.reduce((a, b) => ((b.w ?? 0) > (a.w ?? 0) ? b : a))
  const src = img.getAttribute('src') ? img.src : ''
  if (src && !list.some((c) => c.x === 1)) list.push({ url: src, x: 1 })
  const best = list.reduce<Candidate | undefined>((a, b) => (!a || b.x > a.x ? b : a), undefined)
  return { url: best?.url || img.currentSrc || src }
}

/**
 * 保存するファイルの URL を要素から決める。ドラッグ・右クリック・音声と動画のボタン・本文の抽出・一括保存のどれもここを通す。
 * サイトごとの URL の書き換えは、取得するときに background/import.ts で行う。
 */
export function sourceOf(el: Element): string {
  if (el instanceof HTMLImageElement) return largestImage(el).url
  if (el instanceof HTMLMediaElement)
    return el.currentSrc || el.src || el.querySelector<HTMLSourceElement>('source[src]')?.src || ''
  return el.getAttribute('src') ?? ''
}

/** ブラウザが表示しているファイルの URL。右クリックのメニューの srcUrl と比べる。 */
export function shownOf(el: Element): string {
  if (el instanceof HTMLImageElement || el instanceof HTMLMediaElement) return el.currentSrc || el.src
  return ''
}
