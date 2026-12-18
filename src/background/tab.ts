import { type TabRequest, type TabResponses, received } from '../lib/messages.ts'

export interface Page {
  tabId?: number
  frameId?: number
  url?: string
  title?: string
}

/**
 * ページの content script に送る。読み込まれていなければ読み込んで送り直す。
 * 利用者の操作を待つものは、待つあいだにページが移ると届かなくなり、送り直すと移った先で開き直すので、inject を false にして ping で読み込ませてから送る。
 */
export async function askTab<R extends TabRequest>(
  page: Page,
  msg: R,
  { inject = true }: { inject?: boolean } = {},
): Promise<TabResponses[R['type']]> {
  const tabId = page.tabId
  if (tabId === undefined) throw new Error('ページが見つかりません')
  const frameId = page.frameId ?? 0
  let reply: unknown
  try {
    reply = await browser.tabs.sendMessage(tabId, msg, { frameId })
  } catch (e) {
    if (!inject) throw e
    // 拡張機能を入れる前から開いていたページには、まだ読み込まれていない
    await browser.scripting.executeScript({ target: { tabId, frameIds: [frameId] }, files: ['content.js'] })
    reply = await browser.tabs.sendMessage(tabId, msg, { frameId })
  }
  return received(reply)
}
