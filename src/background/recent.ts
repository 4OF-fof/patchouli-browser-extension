import { type Place, isPlace, samePlace } from '../lib/places.ts'

/** 保存先を選ぶときに上に出す、最近保存した保存先。 */

const KEY = 'recentPlaces'
const MAX = 12

export async function recentPlaces(): Promise<Place[]> {
  const got = (await browser.storage.local.get(KEY))[KEY]
  return Array.isArray(got) ? got.filter(isPlace).map((p) => ({ library: p.library, folder: p.folder ?? null })) : []
}

export async function remember(p: Place) {
  if (!p.library) return
  const list = (await recentPlaces()).filter((x) => !samePlace(x, p))
  await browser.storage.local.set({ [KEY]: [{ library: p.library, folder: p.folder }, ...list].slice(0, MAX) })
}
