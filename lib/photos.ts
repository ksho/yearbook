import { GetObjectCommand, S3Client, paginateListObjectsV2 } from '@aws-sdk/client-s3'
import { getCache, waitUntil } from '@vercel/functions'

import { prefixed } from '../AssetConfig'
import { Descriptions, parseDescriptions } from './descriptions'
import { AlbumManifest, ClipManifest } from './responsive'

// Shared S3 access + filename parsing. Both the album page and the home page
// preview strips read through here so there is one definition of "what is in a year".

const SUPPORTED_FILES = ['jpg', 'gif', 'webp', 'mp4']
const BUCKET = 'yearbook-assets'

const s3 = new S3Client({
  region: 'us-east-1',
  credentials: {
    accessKeyId: process.env.AWS_S3_ACCESS_KEY as string,
    secretAccessKey: process.env.AWS_S3_SECRET as string,
  },
})

// Mirrors listKeys against a local folder, for the YEARBOOK_MANIFEST_DIR preview. Without
// it the listing comes from S3 while the bytes come from disk, so a year whose S3 objects
// are still .jpg asks the local server for names it does not have and renders nothing.
async function listLocalKeys(dir: string, prefix: string): Promise<string[]> {
  const { readdir } = await import('node:fs/promises')

  try {
    const names = await readdir(`${dir}/${prefix}`)
    return names
      .filter((name) => SUPPORTED_FILES.some((ext) => name.toLowerCase().endsWith(ext)))
      .map((name) => `${prefix}/${name}`)
  } catch {
    return []
  }
}

// prefixed() is applied to the lookup path, not to the results: S3 hands back whole keys
// already, and listLocalKeys mirrors that by echoing the path it was given. Either way the
// keys that come out are exactly what assetUrl() should be handed.
function listLocalOrRemote(prefix: string): Promise<string[]> {
  const localDir = process.env.YEARBOOK_MANIFEST_DIR
  const path = prefixed(prefix)
  return localDir ? listLocalKeys(localDir, path) : listKeys(path)
}

// Paginates past the 1000-key cap that a bare ListObjectsV2 silently truncates at.
// Only includes keys ending in SUPPORTED_FILES -- filters out directories and any
// weird files like .DS_Store.
async function listKeys(prefix: string): Promise<string[]> {
  const keys: string[] = []

  for await (const page of paginateListObjectsV2({ client: s3 }, { Bucket: BUCKET, Prefix: prefix })) {
    for (const { Key } of page.Contents ?? []) {
      const lower = Key?.toLowerCase()
      if (Key && lower && SUPPORTED_FILES.some((ext) => lower.endsWith(ext))) {
        keys.push(Key)
      }
    }
  }

  return keys
}

// The home page lists every year at once: 45 bucket listings, three per year, before it can
// send a byte. Two caches sit in front of that.
//
// The first is this process-local map. It is the fastest, but on a site with a handful of
// visitors a day most requests land on a fresh instance, where it is empty.
//
// The second is Vercel's Runtime Cache, shared by every instance in a region and kept across
// deploys, so a cold instance reads 15 small entries instead of listing the bucket. It was
// picked over caching the page at Vercel's CDN (s-maxage) so that nothing gated is ever held
// in a cache that answers before the function does. Off Vercel, getCache() is an in-memory
// stand-in, so local dev behaves as it always has.
//
// A listing older than FRESH_MS is still served, and refreshed in the background. So nobody
// waits on S3 unless both caches are empty, and a newly uploaded year shows up on the first
// page view after the one that triggered the refresh.
const FRESH_MS = 5 * 60 * 1000
const SHARED_TTL_SECONDS = 30 * 24 * 60 * 60
const CACHE_TTL_MS = FRESH_MS

interface Listing { at: number; keys: string[] }

const cache = new Map<string, Listing>()
const refreshing = new Map<string, Promise<string[]>>()

// Carries the key prefix so that a prefix change can never be answered with the old layout.
const sharedKey = (year: string) => `listing:${prefixed(year)}`

// The shared cache is an optimisation. If it is unreachable the site lists S3 as before.
async function readShared(year: string): Promise<Listing | null> {
  try {
    const value = (await getCache().get(sharedKey(year))) as Listing | null
    return value && Array.isArray(value.keys) && typeof value.at === 'number' ? value : null
  } catch (error) {
    console.warn(`shared listing cache read failed for ${year}:`, error)
    return null
  }
}

async function writeShared(year: string, listing: Listing): Promise<void> {
  try {
    await getCache().set(sharedKey(year), listing, { ttl: SHARED_TTL_SECONDS })
  } catch (error) {
    console.warn(`shared listing cache write failed for ${year}:`, error)
  }
}

export const fileName = (key: string) => key.split('/').pop() ?? key

// Per-year sidecar written by scripts/derive-sizes.mjs, holding each photo's real
// dimensions and the size tiers that actually exist for it. Without it the grid cannot
// build an honest srcset: tiers bound the longest edge, so a portrait's file in the 2000px
// folder is 1500 wide, and only the manifest knows that.
//
// Returns null for any year that has not been regenerated yet -- most of them, at the time
// of writing -- and the grid falls back to the single-size <img> it has always rendered.
// A missing manifest must never be an error: it is the normal state for an old album.
const manifestCache = new Map<string, { at: number; manifest: unknown }>()

// A year that has not been through derive-sizes.mjs: NoSuchKey from S3, ENOENT from a local
// preview folder. The only manifest failure that is expected, and so the only one not logged.
function isMissingManifest(error: unknown): boolean {
  const { name, code } = (error ?? {}) as { name?: string; code?: string }
  return name === 'NoSuchKey' || code === 'ENOENT'
}

// Reads one private file with the app's own key. Nothing it returns has a public URL, so it
// only reaches a visitor through a page the gate has already let them into.
//
// Local escape hatch: point YEARBOOK_MANIFEST_DIR at the folder derive-sizes.mjs wrote and it
// comes off disk instead of S3, so a year can be checked before 1.4 GB of tiers go up. Unset
// in production, where S3 is the only source.
async function readPrivate(path: string): Promise<string> {
  const key = prefixed(path)
  const localDir = process.env.YEARBOOK_MANIFEST_DIR

  if (localDir) {
    const { readFile } = await import('node:fs/promises')
    return readFile(`${localDir}/${key}`, 'utf8')
  }

  const response = await s3.send(new GetObjectCommand({ Bucket: BUCKET, Key: key }))
  return (await response.Body?.transformToString()) ?? ''
}

// Reads one private per-year JSON sidecar, `{year}/{path}`, through the same cache and with
// the same failure rule as every other: missing is silent, anything else is logged.
async function loadSidecar<T>(year: string, path: string, label: string): Promise<T | null> {
  const cacheKey = `${year}/${path}`
  const hit = manifestCache.get(cacheKey)
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) {
    return hit.manifest as T | null
  }

  let manifest: T | null = null

  try {
    const body = await readPrivate(cacheKey)
    if (body) manifest = JSON.parse(body) as T
  } catch (error) {
    // Anything else still degrades to the old rendering rather than taking the album down --
    // but it is logged, because unlike a missing manifest it is never the normal state.
    //
    // The manifests are private: they list every filename in a year, and those names are
    // what keeps the public photo URLs from being enumerable. That makes AccessDenied here
    // the likeliest failure -- an IAM key without s3:GetObject on them -- and it is a quiet
    // one. The album still renders, on the fallback path, which for 2014-2022 asks for a
    // 1000px tier that v2/ does not have. Without this line the first sign is broken tiles.
    if (!isMissingManifest(error)) {
      console.error(`${label} for ${year} could not be read; rendering without it:`, error)
    }
    manifest = null
  }

  manifestCache.set(cacheKey, { at: Date.now(), manifest })
  return manifest
}

export function loadManifest(year: string): Promise<AlbumManifest | null> {
  return loadSidecar<AlbumManifest>(year, 'manifest.json', 'manifest')
}

// The clip manifest, written by scripts/derive-clips.mjs. Private for the same reason as the
// photo one, and absent -- silently -- for any year whose clips are still animated WebP,
// which then render the old way, as a single <img>.
export function loadClipManifest(year: string): Promise<ClipManifest | null> {
  return loadSidecar<ClipManifest>(year, 'video/manifest.json', 'clip manifest')
}

let descriptions: { at: number; byYear: Descriptions } | null = null

// The words under each year on the home page. They live in a private file rather than in the
// code because a page's code is public: the gate lets /_next/static through, so text written
// into a component can be read there by anyone, passphrase or not.
//
// Unlike a manifest, this file is always meant to be there, so a missing one is logged too. A
// failed read is not cached. It keeps the last copy this instance had, or shows the years and
// photos with no words, and the next visit tries again.
export async function loadDescriptions(): Promise<Descriptions> {
  if (descriptions && Date.now() - descriptions.at < CACHE_TTL_MS) return descriptions.byYear

  try {
    descriptions = { at: Date.now(), byYear: parseDescriptions(await readPrivate('descriptions.md')) }
  } catch (error) {
    console.error('album descriptions could not be read:', error)
  }

  return descriptions?.byYear ?? {}
}

// Sorts by filename only -- keys are timestamp-prefixed, so this is chronological.
// Photos live in {year}/200px and clips in {year}/video/full/800px (or, before a year's clips
// were re-encoded, {year}/video/webp), and interleaving them by name puts a clip in the
// middle of the day it was shot.
function byFileName(a: string, b: string) {
  const aName = fileName(a)
  const bName = fileName(b)

  if (aName === bName) return 0
  return aName < bName ? -1 : 1
}

// Which extension wins when the same photo exists in more than one format. Higher is
// better; anything unlisted sorts last.
const FORMAT_RANK: Record<string, number> = { webp: 2, jpg: 1, jpeg: 1, gif: 0 }

const extensionOf = (key: string) => key.toLowerCase().split('.').pop() ?? ''

// Collapses NAME.jpg and NAME.webp down to one entry, keeping whichever format ranks
// higher. Necessary because regenerating a year writes .webp into a 200px folder that
// already holds the original .jpg exports -- without this every photo in 2021 through 2024
// would appear twice, back to back, since byFileName sorts the pair adjacent.
//
// Doing it here rather than by deleting the old objects is deliberate: it means the new
// tiers can be uploaded alongside the old ones and checked in production before anything
// is removed, and it keeps working if a stray old file is ever left behind.
function preferBestFormat(keys: string[]): string[] {
  const best = new Map<string, string>()

  for (const key of keys) {
    const slug = fileName(key).replace(/\.[^.]+$/, '')
    const current = best.get(slug)
    if (!current || (FORMAT_RANK[extensionOf(key)] ?? -1) > (FORMAT_RANK[extensionOf(current)] ?? -1)) {
      best.set(slug, key)
    }
  }

  return Array.from(best.values())
}

// One listing per year at a time per instance, however many requests ask for it.
function refreshAlbum(year: string): Promise<string[]> {
  const running = refreshing.get(year)
  if (running) return running

  const run = fetchAlbum(year).finally(() => refreshing.delete(year))
  refreshing.set(year, run)
  return run
}

async function fetchAlbum(year: string): Promise<string[]> {
  const [photos, mp4s, webps] = await Promise.all([
    listLocalOrRemote(`${year}/200px`),
    listLocalOrRemote(`${year}/video/full/800px`),
    listLocalOrRemote(`${year}/video/webp`),
  ])

  // A year's clips come from one place or the other, never both. Once any MP4 exists the
  // old animated WebPs are ignored wholesale: their names carry the old recipe's suffix
  // (20220101-120000_40) while the MP4s are named after the originals (20220101-120000), and
  // a clip whose original was trimmed or renamed would not match at all. Switching per year
  // needs no names to line up, and leaves the old files in place as a rollback until
  // video/webp/ is deleted. full/800px is the anchor: written for every clip, and
  // unlike a loop folder it does not depend on which loop length is served.
  //
  // Only the stills are deduplicated. Clips are not reissued in a second format within
  // either folder, so there is nothing there to collapse.
  const videos = mp4s.length ? mp4s : webps
  const keys = videos.concat(preferBestFormat(photos)).sort(byFileName)
  const listing = { at: Date.now(), keys }
  cache.set(year, listing)

  // A local preview reads a folder on disk, which must never be stored as the bucket's listing.
  if (!process.env.YEARBOOK_MANIFEST_DIR) await writeShared(year, listing)

  return keys
}

export async function listAlbum(year: string): Promise<string[]> {
  const isFresh = (listing: Listing) => Date.now() - listing.at < FRESH_MS

  let listing = cache.get(year)
  if (listing && isFresh(listing)) return listing.keys

  if (process.env.YEARBOOK_MANIFEST_DIR) return refreshAlbum(year)

  // Nothing in this instance, or only something stale: see whether another instance has
  // listed the year more recently before going to S3.
  const shared = await readShared(year)
  if (shared && (!listing || shared.at > listing.at)) {
    listing = shared
    cache.set(year, shared)
  }

  if (!listing) return refreshAlbum(year)

  if (!isFresh(listing)) {
    // waitUntil keeps the function alive to finish this after the response has gone out.
    // A failed refresh leaves the stale listing in place, which is still a working page.
    waitUntil(
      refreshAlbum(year).catch((error) => {
        console.error(`background listing refresh failed for ${year}:`, error)
      })
    )
  }

  return listing.keys
}

// Every key across all 15 years is named YYYYMMDD-... -- both the stills
// (20250101-120000-0001.webp) and the clips (20250101-120000-IMG_0001.mp4).
// derive-clips.mjs refuses a source without the prefix for exactly this reason.
const DATE_RE = /^(\d{4})(\d{2})(\d{2})/

export function keyDate(key: string): { year: number; month: number; day: number } | null {
  const match = DATE_RE.exec(fileName(key))
  if (!match) return null

  const month = Number(match[2])
  const day = Number(match[3])
  if (month < 1 || month > 12 || day < 1 || day > 31) return null

  return { year: Number(match[1]), month, day }
}

export const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
]

export const MONTH_ABBR = MONTH_NAMES.map((m) => m.slice(0, 3))

// "January 2, 2025" -- shown as the lightbox caption. Built from the filename rather than
// EXIF so it costs nothing; anything unparseable just gets no caption.
export function formatKeyDate(key: string): string | null {
  const parsed = keyDate(key)
  if (!parsed) return null

  return `${MONTH_NAMES[parsed.month - 1]} ${parsed.day}, ${parsed.year}`
}

export interface MonthMarker {
  month: number
  label: string
  count: number
  // Index into the album's key list of the first item in this month -- what the rail
  // scrolls to, and how far the grid has to reveal before that item exists in the DOM.
  index: number
}

// Walks the (already chronological) key list and records where each month starts.
export function monthMarkers(keys: string[]): MonthMarker[] {
  const markers: MonthMarker[] = []

  keys.forEach((key, index) => {
    const parsed = keyDate(key)
    if (!parsed) return

    const last = markers[markers.length - 1]
    if (last && last.month === parsed.month) {
      last.count += 1
      return
    }

    markers.push({
      month: parsed.month,
      label: MONTH_ABBR[parsed.month - 1],
      count: 1,
      index,
    })
  })

  return markers
}

// Picks `count` items spread evenly across the year for the home page preview strip,
// so a year reads as January-to-December rather than as one afternoon in March.
export function spreadSample(keys: string[], count: number): string[] {
  if (keys.length <= count) return keys

  const step = keys.length / count
  return Array.from({ length: count }, (_, i) => keys[Math.floor(i * step)])
}
