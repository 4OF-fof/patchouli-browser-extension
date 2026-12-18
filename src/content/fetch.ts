import { type Download, open, toBase64 } from '../lib/fetch.ts'
import type { TabResponses } from '../lib/messages.ts'
import { Failed, type FailureInfo } from '../lib/reasons.ts'

/** バックグラウンドが読みに来なくなった取得は、これだけたてば止める。 */
const FORGET_AFTER = 5 * 60 * 1000

interface Open {
  download: Download
  timer: ReturnType<typeof setTimeout>
}

const opened = new Map<string, Open>()

const infoOf = (e: unknown): FailureInfo => (e instanceof Failed ? e.info : { reason: 'network' })

function forget(id: string) {
  const o = opened.get(id)
  if (!o) return
  clearTimeout(o.timer)
  o.download.cancel()
  opened.delete(id)
}

const later = (id: string) => setTimeout(() => forget(id), FORGET_AFTER)

/** ページの中で、ページと同じ Cookie と HTTP キャッシュで取得を始める。CORS で読めなければ失敗を返す。 */
export async function startFetch(id: string, url: string, accept: string | undefined): Promise<TabResponses['fetch']> {
  try {
    const download = await open(url, { page: true, ...(accept && { accept }) })
    opened.set(id, { download, timer: later(id) })
    return { head: download.head }
  } catch (e) {
    return { failed: infoOf(e) }
  }
}

/** 本文を CHUNK ずつ Base64 で渡す。ページ側で全体を 1 つにまとめない。 */
export async function readFetch(id: string): Promise<TabResponses['read']> {
  const o = opened.get(id)
  if (!o) return { failed: { reason: 'truncated' } }
  clearTimeout(o.timer)
  try {
    const bytes = await o.download.next()
    if (!bytes) {
      forget(id)
      return { done: true }
    }
    o.timer = later(id)
    return { data: toBase64(bytes), size: bytes.length }
  } catch (e) {
    forget(id)
    return { failed: infoOf(e) }
  }
}

export function cancelFetch(id: string) {
  forget(id)
}

export function cancelAll() {
  for (const id of [...opened.keys()]) forget(id)
}
