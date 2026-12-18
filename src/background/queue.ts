import { Failed } from '../lib/reasons.ts'

/*
 * ブラウザで取得するときの待ち行列。コアと同じ決まりで、同じホストへは PER_HOST 本・全体で TOTAL 本まで取得し、
 * 接続の失敗と RETRY_STATUS は RETRIES 回まで取り直す。429 を受けたホストは、待つあいだほかの取得も止める。
 */

const PER_HOST = 2
export const TOTAL = 4
const RETRIES = 3
const RETRY_STATUS = new Set([408, 429, 500, 502, 503, 504])
/** Retry-After がこれより長ければ、待たずに失敗にする。 */
const MAX_WAIT = 120_000
/** 429 に Retry-After がないときに待つ時間。 */
const RATE_WAIT = 60_000
const MIN_BACKOFF = 1000
const MAX_BACKOFF = 30_000

interface Waiter {
  host: string
  grant: () => void
}

const active = new Map<string, number>()
let total = 0
const paused = new Map<string, number>()
const waiting: Waiter[] = []

const isFree = (host: string) =>
  total < TOTAL && (active.get(host) ?? 0) < PER_HOST && (paused.get(host) ?? 0) <= Date.now()

function pump() {
  for (let i = 0; i < waiting.length; ) {
    const w = waiting[i]
    if (w && isFree(w.host)) {
      waiting.splice(i, 1)
      total++
      active.set(w.host, (active.get(w.host) ?? 0) + 1)
      w.grant()
    } else {
      i++
    }
  }
}

function give(host: string) {
  total--
  const n = (active.get(host) ?? 1) - 1
  if (n > 0) active.set(host, n)
  else active.delete(host)
  pump()
}

function pause(host: string, ms: number) {
  const until = Date.now() + ms
  if ((paused.get(host) ?? 0) >= until) return
  paused.set(host, until)
  setTimeout(() => {
    if ((paused.get(host) ?? 0) <= Date.now()) paused.delete(host)
    pump()
  }, ms)
}

export const hostOf = (url: string) => {
  try {
    return new URL(url).host
  } catch {
    return ''
  }
}

/** ホストの枠が空くまで待って取る。返した関数で枠を返す。 */
export function slot(host: string, signal?: AbortSignal): Promise<() => void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason)
      return
    }
    const onAbort = () => {
      const i = waiting.indexOf(w)
      if (i >= 0) waiting.splice(i, 1)
      reject(signal?.reason)
    }
    const w: Waiter = {
      host,
      grant: () => {
        signal?.removeEventListener('abort', onAbort)
        let given = false
        resolve(() => {
          if (given) return
          given = true
          give(host)
        })
      },
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    waiting.push(w)
    pump()
  })
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason)
      return
    }
    const onAbort = () => {
      clearTimeout(timer)
      reject(signal?.reason)
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function backoff(n: number): number {
  const cap = Math.min(MAX_BACKOFF, MIN_BACKOFF * 2 ** n)
  return Math.max(MIN_BACKOFF, cap / 2 + (Math.random() * cap) / 2)
}

const rateLimited = (e: Failed) =>
  new Failed(
    { reason: 'rateLimited', ...(e.status !== undefined && { status: e.status }), ...(e.retryAfter !== undefined && { retryAfter: e.retryAfter }) },
    'browser',
  )

/** 取り直すまで待つ時間。取り直さないなら undefined。 */
function retryWait(e: unknown, n: number): number | undefined {
  if (!(e instanceof Failed) || e.by !== 'browser') return undefined
  const status = e.status
  if (e.reason !== 'network' && (status === undefined || !RETRY_STATUS.has(status))) return undefined
  const after = e.retryAfter !== undefined ? e.retryAfter * 1000 : status === 429 ? RATE_WAIT : undefined
  if (after !== undefined && after > MAX_WAIT) throw rateLimited(e)
  if (n >= RETRIES) {
    if (status === 429) throw rateLimited(e)
    return undefined
  }
  return after ?? backoff(n)
}

/**
 * 枠を取って attempt を行い、決まりに従って取り直す。成功したら、本文を読み終えるまで枠を持ったまま返す。
 * attempt は失敗を Failed（by が browser）で投げる。
 */
export async function request<T>(
  url: string,
  attempt: () => Promise<T>,
  signal?: AbortSignal,
): Promise<{ value: T; release: () => void }> {
  const host = hostOf(url)
  for (let n = 0; ; n++) {
    const release = await slot(host, signal)
    let wait: number | undefined
    try {
      return { value: await attempt(), release }
    } catch (e) {
      release()
      if (signal?.aborted) throw signal.reason
      wait = retryWait(e, n)
      if (wait === undefined) throw e
      if (e instanceof Failed && e.status === 429) pause(host, wait)
    }
    await sleep(wait, signal)
  }
}
