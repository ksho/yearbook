// The album page's filters: photo/video and camera.
//
// Client-safe, like lib/responsive.ts: the album page filters in the browser, over the key
// list and photo index getServerSideProps already shipped. A year is at most a couple of
// thousand items, so there is nothing to gain from a round trip.

import { PhotoIndex, photoSlug } from './responsive'

export type MediaKind = 'all' | 'photo' | 'video'

export interface AlbumFilter {
  kind: MediaKind
  // A label from cameraLabel(), or null for every camera.
  camera: string | null
}

export const NO_FILTER: AlbumFilter = { kind: 'all', camera: null }

export const isFiltered = (filter: AlbumFilter) => filter.kind !== 'all' || filter.camera !== null

// Clips live under {year}/video/webp and stills under {year}/200px -- see listAlbum(). The
// path is the only reliable signal: clips have no manifest entry, and 2020's are GIF data
// with a .webp name, so neither the manifest nor the extension can tell them apart.
export const isClip = (key: string) => key.includes('/video/')

const matchesKind = (key: string, kind: MediaKind) =>
  kind === 'all' || (kind === 'video') === isClip(key)

// Clips never match a camera: they have no manifest entry, so no EXIF was ever read for them.
const matchesCamera = (key: string, photos: PhotoIndex, camera: string | null) =>
  camera === null || photos[photoSlug(key)]?.camera === camera

export function applyFilter(keys: string[], photos: PhotoIndex, filter: AlbumFilter): string[] {
  if (!isFiltered(filter)) return keys

  return keys.filter(
    (key) => matchesKind(key, filter.kind) && matchesCamera(key, photos, filter.camera)
  )
}

export interface CameraOption {
  camera: string
  count: number
}

export interface FilterFacets {
  // Counts under the current camera choice, so "videos 0" says what clicking it would show.
  kinds: Record<MediaKind, number>
  // Every camera in the album, busiest first, counted under the current photo/video
  // choice. A camera with nothing to show still stays listed, at zero, so the menu does
  // not rearrange itself or empty out when "videos" is picked.
  cameras: CameraOption[]
  // Whether each control is worth showing at all. Decided from the whole album, not the
  // filtered view, so picking a camera never makes the photo/video control vanish.
  showKinds: boolean
  showCameras: boolean
}

export function filterFacets(keys: string[], photos: PhotoIndex, filter: AlbumFilter): FilterFacets {
  const kinds: Record<MediaKind, number> = { all: 0, photo: 0, video: 0 }
  // camera -> [count under the photo/video choice, count across the album]
  const cameraCounts = new Map<string, [number, number]>()
  let clips = 0

  for (const key of keys) {
    const clip = isClip(key)
    const camera = photos[photoSlug(key)]?.camera
    if (clip) clips += 1

    if (matchesCamera(key, photos, filter.camera)) {
      kinds.all += 1
      kinds[clip ? 'video' : 'photo'] += 1
    }

    if (camera) {
      const counts = cameraCounts.get(camera) ?? [0, 0]
      if (matchesKind(key, filter.kind)) counts[0] += 1
      counts[1] += 1
      cameraCounts.set(camera, counts)
    }
  }

  // Ordered by the album-wide count so the menu holds still as the counts change.
  const cameras = Array.from(cameraCounts)
    .sort(([a, [, aTotal]], [b, [, bTotal]]) => bTotal - aTotal || a.localeCompare(b))
    .map(([camera, [count]]) => ({ camera, count }))

  return {
    kinds,
    cameras,
    showKinds: clips > 0 && clips < keys.length,
    // One camera, or none recorded, leaves nothing to choose between.
    showCameras: cameraCounts.size > 1,
  }
}
