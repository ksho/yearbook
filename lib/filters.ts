// The album page's filters: photo/video, camera and tag.
//
// Client-safe, like lib/responsive.ts: the album page filters in the browser, over the key
// list and photo index getServerSideProps already shipped. A year is at most a couple of
// thousand items, so there is nothing to gain from a round trip.

import { PhotoIndex, PhotoMeta, photoSlug } from './responsive'

export type MediaKind = 'all' | 'photo' | 'video'

export interface AlbumFilter {
  kind: MediaKind
  // A label from cameraLabel(), or null for every camera.
  camera: string | null
  // An entry from APPROVED_TAGS in lib/tags.ts, or null for everything.
  tag: string | null
}

export const NO_FILTER: AlbumFilter = { kind: 'all', camera: null, tag: null }

export const isFiltered = (filter: AlbumFilter) =>
  filter.kind !== 'all' || filter.camera !== null || filter.tag !== null

// Stable across renders and distinct for every filter -- AlbumContent is keyed on it.
export const filterKey = (filter: AlbumFilter) =>
  JSON.stringify([filter.kind, filter.camera, filter.tag])

// Clips live under {year}/video/webp and stills under {year}/200px -- see listAlbum(). The
// path is the only reliable signal: clips have no manifest entry, and 2020's are GIF data
// with a .webp name, so neither the manifest nor the extension can tell them apart.
export const isClip = (key: string) => key.includes('/video/')

// Whether one item passes each filter on its own. Clips never match a camera or a tag:
// they have no manifest entry, so no metadata was ever read for them.
function matches(key: string, meta: PhotoMeta | undefined, filter: AlbumFilter) {
  return {
    kind: filter.kind === 'all' || (filter.kind === 'video') === isClip(key),
    camera: filter.camera === null || meta?.camera === filter.camera,
    tag: filter.tag === null || (meta?.tags?.includes(filter.tag) ?? false),
  }
}

export function applyFilter(keys: string[], photos: PhotoIndex, filter: AlbumFilter): string[] {
  if (!isFiltered(filter)) return keys

  return keys.filter((key) => {
    const m = matches(key, photos[photoSlug(key)], filter)
    return m.kind && m.camera && m.tag
  })
}

export interface FacetOption {
  value: string
  count: number
}

export interface FilterFacets {
  // Each control is counted under the other two, so a number says what choosing it would
  // show from where you are now -- "videos 0" with a camera picked, for instance.
  kinds: Record<MediaKind, number>
  // Every camera and every approved tag in the album, most-used first across the whole
  // album. One with nothing to show under the current filters stays listed at zero, so a
  // menu does not rearrange itself or empty out as the other controls change.
  cameras: FacetOption[]
  tags: FacetOption[]
  // Whether each control is worth showing at all. Decided from the whole album, not the
  // filtered view, so picking one filter never makes another control vanish.
  showKinds: boolean
  showCameras: boolean
  showTags: boolean
}

// value -> [count under the other filters, count across the album]
type Tally = Map<string, [number, number]>

function bump(tally: Tally, value: string, counted: boolean) {
  const counts = tally.get(value) ?? [0, 0]
  if (counted) counts[0] += 1
  counts[1] += 1
  tally.set(value, counts)
}

const toOptions = (tally: Tally): FacetOption[] =>
  Array.from(tally)
    .sort(([a, [, aTotal]], [b, [, bTotal]]) => bTotal - aTotal || a.localeCompare(b))
    .map(([value, [count]]) => ({ value, count }))

export function filterFacets(keys: string[], photos: PhotoIndex, filter: AlbumFilter): FilterFacets {
  const kinds: Record<MediaKind, number> = { all: 0, photo: 0, video: 0 }
  const cameras: Tally = new Map()
  const tags: Tally = new Map()
  let clips = 0

  for (const key of keys) {
    const meta = photos[photoSlug(key)]
    const clip = isClip(key)
    const m = matches(key, meta, filter)
    if (clip) clips += 1

    if (m.camera && m.tag) {
      kinds.all += 1
      kinds[clip ? 'video' : 'photo'] += 1
    }
    if (meta?.camera) bump(cameras, meta.camera, m.kind && m.tag)
    for (const tag of meta?.tags ?? []) bump(tags, tag, m.kind && m.camera)
  }

  return {
    kinds,
    cameras: toOptions(cameras),
    tags: toOptions(tags),
    showKinds: clips > 0 && clips < keys.length,
    // One camera, or none recorded, leaves nothing to choose between.
    showCameras: cameras.size > 1,
    // A single tag is still a choice: those photos, or everything.
    showTags: tags.size > 0,
  }
}
