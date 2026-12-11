import { GetObjectCommand, S3Client, paginateListObjectsV2 } from '@aws-sdk/client-s3'

import { assetUrl, prefixed } from '../AssetConfig'
import { AlbumManifest } from './responsive'

// Shared S3 access + filename parsing. Both the album page and the home page
// preview strips read through here so there is one definition of "what is in a year".

const SUPPORTED_FILES = ['jpg', 'gif', 'webp']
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

// The home page lists every year at once, so without this each page load would fan out
// 15 paginated bucket listings. Keys only change when new photos are uploaded, so a short
// process-local TTL is plenty -- and it resets on every deploy anyway.
const CACHE_TTL_MS = 5 * 60 * 1000
const cache = new Map<string, { at: number; keys: string[] }>()

export const fileName = (key: string) => key.split('/').pop() ?? key

// Per-year sidecar written by scripts/derive-sizes.mjs, holding each photo's real
// dimensions and the size tiers that actually exist for it. Without it the grid cannot
// build an honest srcset: tiers bound the longest edge, so a portrait's file in the 2000px
// folder is 1500 wide, and only the manifest knows that.
//
// Returns null for any year that has not been regenerated yet -- most of them, at the time
// of writing -- and the grid falls back to the single-size <img> it has always rendered.
// A missing manifest must never be an error: it is the normal state for an old album.
const manifestCache = new Map<string, { at: number; manifest: AlbumManifest | null }>()

// A year that has not been through derive-sizes.mjs: NoSuchKey from S3, ENOENT from a local
// preview folder. The only manifest failure that is expected, and so the only one not logged.
function isMissingManifest(error: unknown): boolean {
  const { name, code } = (error ?? {}) as { name?: string; code?: string }
  return name === 'NoSuchKey' || code === 'ENOENT'
}

export async function loadManifest(year: string): Promise<AlbumManifest | null> {
  const hit = manifestCache.get(year)
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) {
    return hit.manifest
  }

  let manifest: AlbumManifest | null = null

  // Local escape hatch: point YEARBOOK_MANIFEST_DIR at the folder derive-sizes.mjs wrote
  // and the album reads the manifest off disk instead of S3, so a year can be checked
  // before 1.4 GB of tiers go up. Unset in production, where S3 is the only source.
  const localDir = process.env.YEARBOOK_MANIFEST_DIR

  try {
    if (localDir) {
      const { readFile } = await import('node:fs/promises')
      const body = await readFile(`${localDir}/${prefixed(`${year}/manifest.json`)}`, 'utf8')
      manifest = JSON.parse(body) as AlbumManifest
      manifestCache.set(year, { at: Date.now(), manifest })
      return manifest
    }

    const response = await s3.send(
      new GetObjectCommand({ Bucket: BUCKET, Key: prefixed(`${year}/manifest.json`) })
    )
    const body = await response.Body?.transformToString()
    if (body) manifest = JSON.parse(body) as AlbumManifest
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
      console.error(`manifest for ${year} could not be read; rendering without it:`, error)
    }
    manifest = null
  }

  manifestCache.set(year, { at: Date.now(), manifest })
  return manifest
}

// Sorts by filename only -- keys are timestamp-prefixed, so this is chronological.
// Photos live in {year}/200px and videos in {year}/video/webp, and interleaving them
// by name puts a clip in the middle of the day it was shot.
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

export async function listAlbum(year: string): Promise<string[]> {
  const hit = cache.get(year)
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) {
    return hit.keys
  }

  const [photos, videos] = await Promise.all([
    listLocalOrRemote(`${year}/200px`),
    listLocalOrRemote(`${year}/video/webp`),
  ])

  // Only the stills are deduplicated. Clips live under their own prefix and are not
  // reissued in a second format, so there is nothing there to collapse.
  const keys = videos.concat(preferBestFormat(photos)).sort(byFileName)
  cache.set(year, { at: Date.now(), keys })

  return keys
}

// Clips have no manifest entry, so nothing records their shape -- but the grid needs every
// item's aspect ratio before anything loads to choose its row breaks (lib/justify.ts). Both
// formats the clips come in store their dimensions in the first 30 bytes, so this reads
// just those: a ranged request through the CDN, or the head of the file in a local preview.
//
// Through the CDN rather than S3 on purpose: the clips are public, and the app's IAM key
// is only granted GetObject on the manifests.
//
// Anything unreadable is simply left out. The grid lays such a clip out at a guessed shape
// and corrects it once the file loads, which costs a reflow but nothing worse.
const HEADER_BYTES = 32

export function headerAspect(bytes: Uint8Array): number | null {
  if (bytes.length < 30) return null

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const ascii = (at: number, length: number) => String.fromCharCode(...Array.from(bytes.subarray(at, at + length)))
  const u24 = (at: number) => bytes[at] | (bytes[at + 1] << 8) | (bytes[at + 2] << 16)

  let width = 0
  let height = 0

  // 2020's clips are GIFs, whatever their folder says.
  if (ascii(0, 4) === 'GIF8') {
    width = view.getUint16(6, true)
    height = view.getUint16(8, true)
  } else if (ascii(0, 4) === 'RIFF' && ascii(8, 4) === 'WEBP') {
    const chunk = ascii(12, 4)
    if (chunk === 'VP8X') {
      // Extended format, which every animated WebP uses: canvas size minus one, 24-bit.
      width = u24(24) + 1
      height = u24(27) + 1
    } else if (chunk === 'VP8 ') {
      width = view.getUint16(26, true) & 0x3fff
      height = view.getUint16(28, true) & 0x3fff
    } else if (chunk === 'VP8L') {
      const bits = view.getUint32(21, true)
      width = (bits & 0x3fff) + 1
      height = ((bits >>> 14) & 0x3fff) + 1
    }
  }

  return width > 0 && height > 0 ? width / height : null
}

async function readHeader(key: string): Promise<Uint8Array | null> {
  const localDir = process.env.YEARBOOK_MANIFEST_DIR

  if (localDir) {
    const { open } = await import('node:fs/promises')
    const file = await open(`${localDir}/${key}`, 'r')
    try {
      const buffer = new Uint8Array(HEADER_BYTES)
      const { bytesRead } = await file.read(buffer, 0, HEADER_BYTES, 0)
      return buffer.subarray(0, bytesRead)
    } finally {
      await file.close()
    }
  }

  const response = await fetch(assetUrl(key), {
    headers: { Range: `bytes=0-${HEADER_BYTES - 1}` },
    signal: AbortSignal.timeout(3000),
  })
  if (!response.ok || !response.body) return null

  // A server that ignores Range sends the whole clip, which can be 16 MB. Take the first
  // chunk and hang up rather than waiting for the rest.
  const reader = response.body.getReader()
  const { value } = await reader.read()
  await reader.cancel()
  return value ?? null
}

const aspectCache = new Map<string, { at: number; aspects: Record<string, number> }>()

export async function loadClipAspects(year: string, keys: string[]): Promise<Record<string, number>> {
  const hit = aspectCache.get(year)
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) {
    return hit.aspects
  }

  const clips = keys.filter((key) => key.includes('/video/'))
  const aspects: Record<string, number> = {}

  await Promise.all(
    clips.map(async (key) => {
      try {
        const header = await readHeader(key)
        const aspect = header && headerAspect(header)
        if (aspect) aspects[key] = aspect
      } catch {
        // Left out; see above.
      }
    })
  )

  aspectCache.set(year, { at: Date.now(), aspects })
  return aspects
}

// Every key across all 15 years is named YYYYMMDD-... -- both the stills
// (20250102-202907-9243.webp) and the clips (20250301-IMG_1286-...webp).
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
