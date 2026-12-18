export interface Place {
  /** ライブラリの ID。空なら未選択 */
  library: string
  /** フォルダの ID。null ならライブラリの直下（フォルダなし） */
  folder: string | null
}

/** Patchouli で許可されたライブラリ。 */
export interface Library {
  id: string
  name: string
  secret: boolean
  /** 秘匿ライブラリで、鍵が開かれていない */
  locked: boolean
}

export interface Folder {
  id: string
  name: string
  /** 親のフォルダの ID。ライブラリの直下なら null */
  parent: string | null
}

/** 1 つのライブラリで保存先を選ぶための情報。 */
export interface Places {
  folders: Folder[]
  tags: string[]
}

export const UNSET: Place = { library: '', folder: null }

export const isPlace = (p: unknown): p is Place =>
  typeof p === 'object' && p !== null && typeof (p as Place).library === 'string' && (p as Place).library !== ''

export const samePlace = (a: Place, b: Place) => a.library === b.library && (a.folder ?? null) === (b.folder ?? null)

/** 直下のフォルダを名前の順に並べる。 */
export function foldersIn(folders: Folder[], parent: string | null): Folder[] {
  return folders.filter((f) => f.parent === parent).toSorted((a, b) => a.name.localeCompare(b.name))
}

function folderPath(folders: Folder[], id: string): Folder[] {
  const path: Folder[] = []
  for (let f = folders.find((x) => x.id === id); f; f = folders.find((x) => x.id === f?.parent)) {
    path.unshift(f)
    if (path.length > 64) break
  }
  return path
}

export function exists(folders: Folder[], p: Place): boolean {
  return !p.folder || folders.some((f) => f.id === p.folder)
}

/** 「ライブラリ / フォルダ / …」の形の名前。ライブラリやフォルダの一覧から引けなければ空。 */
export function placeName(library: Library | undefined, folders: Folder[] | undefined, p: Place): string {
  if (!library) return ''
  if (!p.folder) return library.name
  const path = folders ? folderPath(folders, p.folder) : []
  return path.length ? [library.name, ...path.map((f) => f.name)].join(' / ') : ''
}

export const iconOfPlace = (p: Place) => (p.folder ? 'folder' : 'library')

/** 帯と設定の一覧に出す名前と、その下に添える置き場。 */
export function describe(library: Library, folders: Folder[], p: Place): { name: string; sub: string } {
  const f = p.folder ? folders.find((x) => x.id === p.folder) : undefined
  if (!f) return { name: library.name, sub: '' }
  const parent = f.parent ? folders.find((x) => x.id === f.parent)?.name : undefined
  return { name: f.name, sub: parent ? `${library.name} / ${parent}` : library.name }
}

/** Patchouli の操作に渡す保存先。 */
export function placeParams(p: Place): { library: string; folder?: string } {
  return p.folder ? { library: p.library, folder: p.folder } : { library: p.library }
}
