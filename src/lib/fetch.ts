import type { Fetched } from './messages.ts'

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => {
      const s = String(r.result)
      resolve(s.slice(s.indexOf(',') + 1))
    }
    r.onerror = () => reject(r.error ?? new Error('ファイルの読み込みに失敗しました'))
    r.readAsDataURL(blob)
  })
}

/** URL のファイルを Base64 で取得する。ページから呼ぶと、そのページのログイン状態で取得できる。 */
export async function fetchData(url: string, limit: number): Promise<Fetched> {
  try {
    const r = await fetch(url, { credentials: 'include' })
    if (!r.ok) return { error: `ファイルの取得に失敗しました（${r.status}）` }
    if (Number(r.headers.get('content-length') ?? 0) > limit) return { tooLarge: true }
    const blob = await r.blob()
    if (blob.size > limit) return { tooLarge: true }
    return { data: await blobToBase64(blob), mime: blob.type }
  } catch (e) {
    return { error: `ファイルの取得に失敗しました：${e instanceof Error ? e.message : String(e)}` }
  }
}
