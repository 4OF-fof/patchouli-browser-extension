/*
 * 拡張機能を dist/firefox と dist/chrome に書き出す。
 * Firefox は「一時的なアドオンを読み込む」で dist/firefox/manifest.json を、Chrome は「パッケージ化されていない拡張機能を読み込む」で dist/chrome を選ぶと試せる。
 * --dev を付けると、開発版の Patchouli（Native Messaging のホスト名が .debug で終わるもの）にもつなぐ。
 */
import fs from 'node:fs'
import path from 'node:path'
import * as esbuild from 'esbuild'

const dev = process.argv.includes('--dev')
const watch = process.argv.includes('--watch')
const root = import.meta.dirname
const dist = path.join(root, 'dist')

const HOST = 'dev.4of.patchouli.core'
const hosts = dev ? [`${HOST}.debug`, HOST] : [HOST]

/** Chrome 版の ID（coglbafanhooeljjedebgdjffljkohnb）を決める公開鍵。Patchouli はこの ID からの接続を登録なしで受け付ける。 */
const CHROME_KEY =
  'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAwsL868W5GTpP7NT6LIPn8vQwRh7oYmjbZwHJ8/v361yidS6OLjitqJ4E+rK+EQ3IKPJd+MCTQwKlH80lBYvdjOiO5RmK8bAkR37uP+njSM1Gpx2TL2NXUnSqR/VybzPzC41eA99SFY8xeUnsTyMCaWV2JCHDmVxsYEL8tVX9CSjBE0RD3hjOc3eIF9zlVw4jXUmZXXJ/sdc7ipA1n47WWeQdigp/mmp56aIUTySQpOHq6eHsqiIEs54bYJnII+SVVYpDTxWxtE2w4PceDKT+Rn09hXJKHxdO/ptJf5mvu/S6IiBJl5c+SWAfPSc8OBzhWLcqdm6W18GEZQEWoY6CNwIDAQAB'

interface Target {
  esbuild: string
  manifest: object
  banner?: string
}

const TARGETS: Record<'firefox' | 'chrome', Target> = {
  firefox: {
    esbuild: 'firefox128',
    manifest: {
      browser_specific_settings: { gecko: { id: 'patchouli-clipper@4of.dev', strict_min_version: '128.0' } },
      background: { scripts: ['background.js'] },
    },
  },
  chrome: {
    esbuild: 'chrome126',
    manifest: {
      key: CHROME_KEY,
      minimum_chrome_version: '126',
      background: { service_worker: 'background.js' },
    },
    // 古い Chrome には browser がないため、同じ API を Promise で返す chrome を browser として使う
    banner: 'globalThis.browser ??= chrome;',
  },
}

const manifest = JSON.parse(fs.readFileSync(path.join(root, 'static', 'manifest.json'), 'utf8')) as object

fs.rmSync(dist, { recursive: true, force: true })

const builds = Object.entries(TARGETS).map(([name, t]) => {
  const out = path.join(dist, name)
  fs.cpSync(path.join(root, 'static'), out, { recursive: true })
  fs.writeFileSync(path.join(out, 'manifest.json'), `${JSON.stringify({ ...manifest, ...t.manifest }, null, 2)}\n`)
  const options: esbuild.BuildOptions = {
    entryPoints: ['background', 'content', 'popup', 'options'].map((n) => path.join(root, 'src', `${n}.ts`)),
    outdir: out,
    bundle: true,
    format: 'iife',
    target: t.esbuild,
    // Chrome は非文字（U+FFFF など）をそのまま含む content script を UTF-8 でないとして読み込まないので、ASCII 以外はエスケープする
    charset: 'ascii',
    loader: { '.css': 'text' },
    define: { __HOSTS__: JSON.stringify(hosts), __BROWSER__: JSON.stringify(name) },
    ...(t.banner && { banner: { js: t.banner } }),
    sourcemap: dev ? 'inline' : false,
    logLevel: 'info',
  }
  return options
})

if (watch) {
  for (const options of builds) await (await esbuild.context(options)).watch()
} else {
  await Promise.all(builds.map((options) => esbuild.build(options)))
}
