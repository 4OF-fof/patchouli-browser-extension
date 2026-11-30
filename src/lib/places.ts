export interface Place {
  /** フォルダの ID。null ならライブラリの直下（フォルダなし） */
  folder: string | null
}

/** Patchouli が項目のフォルダを返すときの形。 */
export interface Ref {
  id: string
  name: string
  /** 外側から順に並べたフォルダの名前を「 / 」でつないだもの */
  path: string
}

export interface Folder {
  id: string
  name: string
  /** 印のないフォルダは null、プロジェクトは project、拡張フォルダは <プラグイン ID>/<名前> */
  type: string | null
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

const isProject = (f: Folder) => f.type === 'project'

/** 保存先に選べるフォルダ。拡張フォルダは素材を置けるか分からないため、中のフォルダごと除く。 */
export function placeable(all: Folder[]): Folder[] {
  const byId = new Map(all.map((f) => [f.id, f]))
  const ok = (f: Folder | undefined, depth = 0): boolean =>
    !!f &&
    depth <= all.length &&
    (f.type === null || isProject(f)) &&
    (f.parent === null || ok(byId.get(f.parent), depth + 1))
  return all.filter((f) => ok(f))
}

/** 直下のフォルダ。印のないフォルダを先に、それぞれ名前の順に並べる。 */
export function foldersIn(lib: Places, parent: string | null): Folder[] {
  return lib.folders
    .filter((f) => f.parent === parent)
    .toSorted((a, b) => Number(isProject(a)) - Number(isProject(b)) || a.name.localeCompare(b.name))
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

export type PlaceIcon = 'project' | 'folder' | 'none'

export const iconOf = (f: Folder): PlaceIcon => (isProject(f) ? 'project' : 'folder')

/** 保存先のアイコン。フォルダの一覧がまだ届いていなければ、印のないフォルダのものにする。 */
export function iconOfPlace(lib: Places | undefined, p: Place): PlaceIcon {
  if (!p.folder) return 'none'
  const f = lib?.folders.find((x) => x.id === p.folder)
  return f ? iconOf(f) : 'folder'
}

/** 帯と設定の一覧に出す名前と、その下に添える種類。 */
export function describe(lib: Places, p: Place): { name: string; sub: string; icon: PlaceIcon } {
  if (!p.folder) return { name: 'フォルダなし', sub: '', icon: 'none' }
  const f = lib.folders.find((x) => x.id === p.folder)
  if (!f) return { name: 'フォルダ', sub: '', icon: 'folder' }
  if (isProject(f)) return { name: f.name, sub: 'プロジェクト', icon: 'project' }
  const parent = f.parent ? lib.folders.find((x) => x.id === f.parent)?.name : undefined
  return { name: f.name, sub: parent ? `${parent} のフォルダ` : 'フォルダ', icon: 'folder' }
}

/** Patchouli の操作に渡す保存先（ID）。 */
export function placeParams(p: Place): { folder?: string } {
  return p.folder ? { folder: p.folder } : {}
}
