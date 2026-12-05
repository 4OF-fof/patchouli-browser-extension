/** Native Messaging のホスト名。build.ts が埋め込み、先頭から順につなぐ。 */
declare const __HOSTS__: string[]

/** 書き出し先のブラウザ。build.ts が埋め込む。 */
declare const __BROWSER__: 'firefox' | 'chrome'

declare module '*.css' {
  const text: string
  export default text
}
