import { addStyle } from '../lib/dom.ts'
import contentCss from '../styles/content.css'
import tokensCss from '../styles/tokens.css'
import uiCss from '../styles/ui.css'

let shadow: ShadowRoot | undefined
let host: HTMLElement | undefined

/** ページの CSS と混ざらないよう、閉じた Shadow DOM に部品を置く。 */
export function root(): ShadowRoot {
  if (shadow && host?.isConnected) return shadow
  host = document.createElement('patchouli-clipper')
  host.setAttribute('style', 'all: initial; position: fixed; left: 0; top: 0; width: 0; height: 0; z-index: 2147483647;')
  shadow = host.attachShadow({ mode: 'closed' })
  addStyle(shadow, tokensCss, uiCss, contentCss)
  document.documentElement.append(host)
  return shadow
}

export function removeRoot() {
  host?.remove()
  host = undefined
  shadow = undefined
}

export const isOurs = (el: Element) => el === host
