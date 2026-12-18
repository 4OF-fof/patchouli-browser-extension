import { type TabRequest, type TabResponses, received } from '../lib/messages.ts'

export interface Page {
  tabId?: number
  frameId?: number
  url?: string
  title?: string
}

export async function askTab<R extends TabRequest>(page: Page, msg: R): Promise<TabResponses[R['type']]> {
  const tabId = page.tabId
  if (tabId === undefined) throw new Error('ページが見つかりません')
  const frameId = page.frameId ?? 0
  let reply: unknown
  try {
    reply = await browser.tabs.sendMessage(tabId, msg, { frameId })
  } catch {
    // 拡張機能を入れる前から開いていたページには、まだ読み込まれていない
    await browser.scripting.executeScript({ target: { tabId, frameIds: [frameId] }, files: ['content.js'] })
    reply = await browser.tabs.sendMessage(tabId, msg, { frameId })
  }
  return received(reply)
}
