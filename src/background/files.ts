const EXT_OF_TYPE: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/avif': 'avif',
  'image/svg+xml': 'svg',
  'image/bmp': 'bmp',
  'image/x-icon': 'ico',
  'image/vnd.microsoft.icon': 'ico',
  'image/tiff': 'tif',
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/ogg': 'ogg',
  'audio/opus': 'opus',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/wave': 'wav',
  'audio/flac': 'flac',
  'audio/x-flac': 'flac',
  'audio/aac': 'aac',
  'audio/mp4': 'm4a',
  'audio/x-m4a': 'm4a',
  'audio/webm': 'weba',
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'video/ogg': 'ogv',
  'video/quicktime': 'mov',
  'video/x-matroska': 'mkv',
}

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

const hasExt = (name: string) => /\.[a-z0-9]{1,5}$/i.test(name)

/** 取り込むファイルの名前。URL の末尾を使い、拡張子がなければ形式から付ける。 */
export function fileName(src: string, mime: string, fallback: string): string {
  const base = safeName(lastSegment(src)) || safeName(fallback) || 'download'
  if (hasExt(base)) return base
  const ext = EXT_OF_TYPE[mime.split(';')[0]?.trim().toLowerCase() ?? '']
  return ext ? `${base}.${ext}` : base
}

/** トーストに出す名前。 */
export function displayName(src: string, fallback: string): string {
  return safeName(lastSegment(src)) || fallback
}
