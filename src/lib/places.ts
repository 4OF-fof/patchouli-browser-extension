export interface Place {
  /** フォルダの ID。null ならライブラリの直下（フォルダなし） */
  folder: string | null
}

export interface Folder {
  id: string
  name: string
  /** 親のフォルダの ID。ライブラリの直下なら null */
  parent: string | null
}

/** Patchouli から受け取った、保存先を選ぶための情報。 */
export interface Places {
  folders: Folder[]
  tags: string[]
}

export const ROOT: Place = { folder: null }

export const samePlace = (a: Place, b: Place) => (a.folder ?? null) === (b.folder ?? null)

/** 直下のフォルダを名前の順に並べる。 */
export function foldersIn(lib: Places, parent: string | null): Folder[] {
  return lib.folders.filter((f) => f.parent === parent).toSorted((a, b) => a.name.localeCompare(b.name))
}

function folderPath(lib: Places, id: string): Folder[] {
  const path: Folder[] = []
  for (let f = lib.folders.find((x) => x.id === id); f; f = lib.folders.find((x) => x.id === f?.parent)) {
    path.unshift(f)
    if (path.length > 64) break
  }
  return path
}

export function exists(lib: Places, p: Place): boolean {
  return !p.folder || lib.folders.some((f) => f.id === p.folder)
}

/** 「フォルダ / フォルダ / …」の形の名前。フォルダの一覧がまだ届いていないか、見つからなければ空。 */
export function placeName(lib: Places | undefined, p: Place): string {
  if (!p.folder) return 'フォルダなし'
  if (!lib) return ''
  return folderPath(lib, p.folder)
    .map((f) => f.name)
    .join(' / ')
}

export const iconOfPlace = (p: Place) => (p.folder ? 'folder' : 'none')

/** 帯と設定の一覧に出す名前と、その下に添える種類。 */
export function describe(lib: Places, p: Place): { name: string; sub: string } {
  if (!p.folder) return { name: 'フォルダなし', sub: '' }
  const f = lib.folders.find((x) => x.id === p.folder)
  if (!f) return { name: 'フォルダ', sub: '' }
  const parent = f.parent ? lib.folders.find((x) => x.id === f.parent)?.name : undefined
  return { name: f.name, sub: parent ? `${parent} のフォルダ` : 'フォルダ' }
}

/** Patchouli の操作に渡す保存先（ID）。 */
export function placeParams(p: Place): { folder?: string } {
  return p.folder ? { folder: p.folder } : {}
}
