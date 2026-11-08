/** Native Messaging のホスト名。build.ts が埋め込み、先頭から順につなぐ。 */
declare const __HOSTS__: string[]

declare module '*.css' {
  const text: string
  export default text
}
