/** 取得と取り込みの失敗の理由。コアの error.data の reason と同じ。 */
export type Reason =
  | 'http'
  | 'unauthorized'
  | 'challenge'
  | 'notFound'
  | 'rateLimited'
  | 'tooLarge'
  | 'notMedia'
  | 'empty'
  | 'truncated'
  | 'timeout'
  | 'network'
  | 'blocked'

export interface FailureInfo {
  reason: Reason
  status?: number
  /** 待つ秒数 */
  retryAfter?: number
}

/** 理由の分かる失敗。by はどこで起きたか（拡張機能の取得か、コアか）。 */
export class Failed extends Error {
  readonly reason: Reason
  readonly status?: number
  readonly retryAfter?: number

  constructor(
    info: FailureInfo,
    readonly by: 'browser' | 'core',
    message?: string,
  ) {
    super(message ?? info.reason)
    this.reason = info.reason
    if (info.status !== undefined) this.status = info.status
    if (info.retryAfter !== undefined) this.retryAfter = info.retryAfter
  }

  get info(): FailureInfo {
    return {
      reason: this.reason,
      ...(this.status !== undefined && { status: this.status }),
      ...(this.retryAfter !== undefined && { retryAfter: this.retryAfter }),
    }
  }
}

const REASONS = new Set<string>([
  'http',
  'unauthorized',
  'challenge',
  'notFound',
  'rateLimited',
  'tooLarge',
  'notMedia',
  'empty',
  'truncated',
  'timeout',
  'network',
  'blocked',
])

export const isReason = (v: unknown): v is Reason => typeof v === 'string' && REASONS.has(v)

const code = (f: FailureInfo) => (f.status ? `（${f.status}）` : '')

const later = (seconds: number) => (seconds < 90 ? `${Math.max(1, Math.ceil(seconds))} 秒` : `${Math.ceil(seconds / 60)} 分`)

/** 理由ごとの原因と次の手。Popup の幅に収まるよう短く書く。 */
const TEXTS: Record<Reason, (f: FailureInfo) => { cause: string; next: string }> = {
  http: (f) => ({ cause: `サーバーがエラーを返しました${code(f)}`, next: '時間をおいて保存し直してください' }),
  unauthorized: (f) => ({ cause: `ログインが必要です${code(f)}`, next: 'ログイン後に保存し直してください' }),
  challenge: () => ({ cause: 'ボット対策で拒否されました', next: 'ページを開いて確認を通過してください' }),
  notFound: (f) => ({ cause: `ファイルが見つかりません${code(f)}`, next: '再読み込みしてから保存し直してください' }),
  rateLimited: (f) => ({
    cause: 'アクセスが制限されています',
    next: f.retryAfter ? `${later(f.retryAfter)}ほど待って保存し直してください` : '時間をおいて保存し直してください',
  }),
  tooLarge: () => ({ cause: '2 GB を超えています', next: 'ブラウザでダウンロードしてください' }),
  notMedia: () => ({ cause: 'Web ページが返されました', next: '再読み込みしてから保存し直してください' }),
  empty: () => ({ cause: 'ファイルが空です', next: '再読み込みしてから保存し直してください' }),
  truncated: () => ({ cause: 'ダウンロードが途中で途切れました', next: '保存し直してください' }),
  timeout: () => ({ cause: '応答がありません', next: '時間をおいて保存し直してください' }),
  network: () => ({ cause: 'サーバーに接続できません', next: '接続を確認してから保存し直してください' }),
  blocked: () => ({ cause: 'このアドレスからは取得できません', next: 'ブラウザでダウンロードしてください' }),
}

/** 保存に失敗したときの知らせ。1 行目に名前と原因、2 行目に次の手を書く。 */
export function failureText(name: string, e: unknown): string {
  if (e instanceof Failed) {
    const { cause, next } = TEXTS[e.reason](e.info)
    return `「${name}」：${cause}\n${next}`
  }
  return `「${name}」：${e instanceof Error ? e.message : String(e)}`
}

/** 配信形式の音声・動画の代わりに、ページの URL を保存したときの知らせ。 */
export function streamText(name: string, where: string): string {
  return where
    ? `「${name}」はストリーミング配信のため、ページの URL を「${where}」に保存しました`
    : `「${name}」はストリーミング配信のため、ページの URL を保存しました`
}
