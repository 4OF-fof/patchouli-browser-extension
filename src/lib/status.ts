import type { ConnState } from './messages.ts'

export const STATE_LABEL: Record<ConnState, string> = {
  connecting: '接続中',
  waiting: '許可待ち',
  connected: '接続済み',
  offline: '未接続',
}

export const STATE_COLOR: Record<ConnState, string> = {
  connecting: 'var(--muted)',
  waiting: 'var(--warm-ink)',
  connected: 'var(--ok)',
  offline: 'var(--danger)',
}

export const NOT_REGISTERED = 'この拡張機能は Patchouli のコネクタに登録されていません。'
export const WAITING_HINT = 'Patchouli に表示された確認ダイアログで許可すると、保存できるようになります。'
