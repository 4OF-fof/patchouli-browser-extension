/*
 * 拡張機能を dist/ に書き出す。Firefox の「一時的なアドオンを読み込む」で dist/manifest.json を選ぶと試せる。
 * --dev を付けると、開発版の Patchouli（Native Messaging のホスト名が .debug で終わるもの）にもつなぐ。
 */
import fs from 'node:fs'
import path from 'node:path'
import * as esbuild from 'esbuild'

const dev = process.argv.includes('--dev')
const watch = process.argv.includes('--watch')
const root = import.meta.dirname
const out = path.join(root, 'dist')

const HOST = 'dev.4of.patchouli'
const hosts = dev ? [`${HOST}.debug`, HOST] : [HOST]

fs.rmSync(out, { recursive: true, force: true })
fs.cpSync(path.join(root, 'static'), out, { recursive: true })

const options: esbuild.BuildOptions = {
  entryPoints: ['background', 'content', 'popup', 'options'].map((n) => path.join(root, 'src', `${n}.ts`)),
  outdir: out,
  bundle: true,
  format: 'iife',
  target: 'firefox128',
  charset: 'utf8',
  loader: { '.css': 'text' },
  define: { __HOSTS__: JSON.stringify(hosts) },
  sourcemap: dev ? 'inline' : false,
  logLevel: 'info',
}

if (watch) {
  const ctx = await esbuild.context(options)
  await ctx.watch()
} else {
  await esbuild.build(options)
}
