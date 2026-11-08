export interface Place {
  project: string | null
  /** グループの ID。指定したときは、グループのプロジェクトに入る */
  group: string | null
}

export interface Project {
  name: string
  count: number
}

export interface Group {
  id: string
  name: string
  project: string | null
  parent: string | null
}

/** Patchouli から受け取った、所属を選ぶための情報。 */
export interface Places {
  projects: Project[]
  groups: Group[]
  tags: string[]
}

export const ROOT: Place = { project: null, group: null }

export const samePlace = (a: Place, b: Place) =>
  a.group || b.group ? a.group === b.group : (a.project ?? null) === (b.project ?? null)

export function groupsIn(lib: Places, p: Place): Group[] {
  return lib.groups
    .filter((g) => g.parent === p.group && (p.group !== null || g.project === p.project))
    .toSorted((a, b) => a.name.localeCompare(b.name))
}

function groupPath(lib: Places, id: string): Group[] {
  const path: Group[] = []
  for (let g = lib.groups.find((x) => x.id === id); g; g = lib.groups.find((x) => x.id === g?.parent)) {
    path.unshift(g)
    if (path.length > 64) break
  }
  return path
}

export function exists(lib: Places, p: Place): boolean {
  if (p.group) return lib.groups.some((g) => g.id === p.group)
  if (p.project) return lib.projects.some((x) => x.name === p.project)
  return true
}

/** 「プロジェクト / グループ / …」の形の名前。グループの名前がまだ届いていなければ空。 */
export function placeName(lib: Places | undefined, p: Place): string {
  if (p.group && !lib) return ''
  const group = p.group && lib ? lib.groups.find((g) => g.id === p.group) : undefined
  const names = [
    ...(group?.project ? [group.project] : p.project ? [p.project] : []),
    ...(group && lib ? groupPath(lib, group.id).map((g) => g.name) : []),
  ]
  return names.length ? names.join(' / ') : '所属なし'
}

export type PlaceIcon = 'project' | 'group' | 'none'

/** 帯と設定の一覧に出す名前と、その下に添える種類。 */
export function describe(lib: Places, p: Place): { name: string; sub: string; icon: PlaceIcon } {
  if (p.group) {
    const g = lib.groups.find((x) => x.id === p.group)
    if (!g) return { name: 'グループ', sub: '', icon: 'group' }
    const parent = g.parent ? lib.groups.find((x) => x.id === g.parent)?.name : g.project
    return { name: g.name, sub: parent ? `${parent} のグループ` : 'グループ', icon: 'group' }
  }
  if (p.project) return { name: p.project, sub: 'プロジェクト', icon: 'project' }
  return { name: '所属なし', sub: '', icon: 'none' }
}

/** Patchouli の操作に渡す所属。グループを指定したときは、プロジェクトを渡さない。 */
export function placeParams(p: Place): { project?: string; group?: string } {
  if (p.group) return { group: p.group }
  if (p.project) return { project: p.project }
  return {}
}
