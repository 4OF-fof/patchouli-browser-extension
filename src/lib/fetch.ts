import { Failed, type Reason } from './reasons.ts'

/** コアへ 1 回で送る大きさ。uploads.append が受け取るのはデコード後 8 MiB まで。 */
export const CHUNK = 8 * 1024 * 1024
/** 取り込めるファイルの上限。コアと同じ。 */
export const LIMIT = 2 * 1024 * 1024 * 1024
/** ヘッダーが届くまで・本文が途切れてから、これだけ待つ。 */
const WAIT = 60_000

export interface Head {
  status: number
  /** Content-Type */
  type: string
  /** Content-Disposition の生の値 */
  disposition?: string
  /** リダイレクト後の URL */
  final: string
}

/** 本文の一部。data は Base64、size はデコード後の大きさ。 */
export interface Chunk {
  data: string
  size: number
}

export function toBase64(bytes: Uint8Array): string {
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}

/** Retry-After（秒か HTTP の日付）を秒にする。 */
export function retryAfterOf(v: string | null): number | undefined {
  if (!v) return undefined
  const s = v.trim()
  if (/^\d+$/.test(s)) return Number(s)
  const at = Date.parse(s)
  return Number.isNaN(at) ? undefined : Math.max(0, (at - Date.now()) / 1000)
}

const challenged = (h: Headers) =>
  h.get('cf-mitigated')?.toLowerCase() === 'challenge' || /^(challenge|captcha)$/i.test(h.get('x-amzn-waf-action') ?? '')

function reasonOf(status: number, h: Headers): Reason {
  if (challenged(h)) return 'challenge'
  if (status === 401 || status === 403) return 'unauthorized'
  if (status === 404 || status === 410) return 'notFound'
  if (status === 429) return 'rateLimited'
  return 'http'
}

const fail = (reason: Reason, extra: { status?: number; retryAfter?: number } = {}) =>
  new Failed({ reason, ...extra }, 'browser')

export interface OpenOptions {
  /** 画像の Accept など。省くとブラウザの既定 */
  accept?: string
  /** ページの中で取得する。ページと同じ HTTP キャッシュを使う */
  page?: boolean
  signal?: AbortSignal
}

/**
 * URL の取得を始め、ヘッダーまで読む。本文は next で CHUNK ずつ読む。
 * ヘッダーまでと、本文が途切れてから WAIT で打ち切る。失敗は Failed で投げ、signal で中止したときはその理由を投げる。
 */
export async function open(url: string, o: OpenOptions = {}): Promise<Download> {
  const ctl = new AbortController()
  const watch = new Watch(ctl, o.signal)
  let r: Response
  try {
    watch.arm()
    r = await fetch(url, {
      credentials: 'include',
      ...(o.page && { cache: 'force-cache' }),
      ...(o.accept && { headers: { Accept: o.accept } }),
      signal: ctl.signal,
    })
  } catch (e) {
    watch.stop()
    throw watch.failure(e, 'network')
  }
  watch.stop()
  const h = r.headers
  if (!r.ok) {
    void r.body?.cancel().catch(() => {})
    const retryAfter = retryAfterOf(h.get('retry-after'))
    throw fail(reasonOf(r.status, h), { status: r.status, ...(retryAfter !== undefined && { retryAfter }) })
  }
  const length = Number(h.get('content-length') ?? Number.NaN)
  if (length > LIMIT) {
    void r.body?.cancel().catch(() => {})
    throw fail('tooLarge')
  }
  // 圧縮されていると Content-Length は本文の大きさと合わないので、圧縮がないと分かるときだけ比べる
  const encoding = h.get('content-encoding')
  const expected = r.type !== 'cors' && (!encoding || encoding === 'identity') && length >= 0 ? length : undefined
  const head: Head = {
    status: r.status,
    type: h.get('content-type') ?? '',
    final: r.url || url,
    ...(h.has('content-disposition') && { disposition: h.get('content-disposition') ?? '' }),
  }
  return new Download(head, r.body?.getReader(), watch, expected)
}

/** 時間切れと中止を見張る。 */
class Watch {
  #timer: ReturnType<typeof setTimeout> | undefined
  timedOut = false

  constructor(
    readonly ctl: AbortController,
    readonly signal: AbortSignal | undefined,
  ) {
    signal?.addEventListener('abort', () => ctl.abort(signal.reason), { once: true })
    if (signal?.aborted) ctl.abort(signal.reason)
  }

  arm() {
    clearTimeout(this.#timer)
    this.#timer = setTimeout(() => {
      this.timedOut = true
      this.ctl.abort()
    }, WAIT)
  }

  stop() {
    clearTimeout(this.#timer)
  }

  failure(e: unknown, otherwise: Reason): unknown {
    if (this.timedOut) return fail('timeout')
    if (this.signal?.aborted) return this.signal.reason
    if (e instanceof Failed) return e
    return fail(otherwise)
  }
}

export class Download {
  #total = 0
  #rest: Uint8Array | undefined
  #done = false

  constructor(
    readonly head: Head,
    private readonly reader: ReadableStreamDefaultReader<Uint8Array> | undefined,
    private readonly watch: Watch,
    private readonly expected: number | undefined,
  ) {
    if (!reader) this.#done = true
  }

  /** 次の CHUNK までを読む。読み終えていれば undefined。 */
  async next(): Promise<Uint8Array | undefined> {
    const parts: Uint8Array[] = []
    let size = 0
    if (this.#rest) {
      parts.push(this.#rest)
      size = this.#rest.length
      this.#rest = undefined
    }
    while (size < CHUNK && !this.#done && this.reader) {
      let got: ReadableStreamReadResult<Uint8Array>
      try {
        this.watch.arm()
        got = await this.reader.read()
      } catch (e) {
        throw this.watch.failure(e, 'truncated')
      } finally {
        this.watch.stop()
      }
      if (got.done) {
        this.#done = true
        if (this.expected !== undefined && this.#total < this.expected) throw fail('truncated')
        break
      }
      this.#total += got.value.length
      if (this.#total > LIMIT) {
        this.cancel()
        throw fail('tooLarge')
      }
      parts.push(got.value)
      size += got.value.length
    }
    if (!size) return undefined
    const all = parts.length === 1 && parts[0] ? parts[0] : concat(parts, size)
    if (all.length <= CHUNK) return all
    this.#rest = all.subarray(CHUNK)
    return all.subarray(0, CHUNK)
  }

  cancel() {
    this.#done = true
    this.#rest = undefined
    void this.reader?.cancel().catch(() => {})
  }
}

function concat(parts: Uint8Array[], size: number): Uint8Array {
  const out = new Uint8Array(size)
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}
