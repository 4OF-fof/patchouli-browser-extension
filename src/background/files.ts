export function safeName(name: string, max = 120): string {
  const s = [...name]
    .map((c) => (c < ' ' || '\\/:*?"<>|'.includes(c) ? '_' : c))
    .join('')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
    .replace(/[. ]+$/, '')
  return [...s].slice(0, max).join('')
}

function lastSegment(src: string): string {
  try {
    const u = new URL(src)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return ''
    const seg = u.pathname.split('/').filter(Boolean).at(-1) ?? ''
    return decodeURIComponent(seg)
  } catch {
    return ''
  }
}

/** 知らせに出す名前。ファイルの名前はコアが決める。 */
export function displayName(src: string, fallback: string): string {
  return safeName(lastSegment(src)) || fallback
}
