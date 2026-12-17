// Turns a manifest entry into the srcset/sizes a <picture> needs.
//
// Deliberately free of any server-only import: AlbumContent is a client component, so
// anything it pulls in ends up in the browser bundle. The S3 side of the manifest lives
// in lib/photos.ts, which imports its types from here rather than the other way round.

import { assetUrl, prefixed } from '../AssetConfig'
import { approvedTags } from './tags'

export interface PhotoMeta {
  name: string
  width: number
  height: number
  // Tier folder names, e.g. [200, 400, 800]. These bound the LONGEST edge.
  tiers: number[]
  // Parallel to `tiers`: the real intrinsic width of each file. Not the same number as the
  // tier for anything portrait -- a 3024x4032 photo's 2000px file is 1500 wide -- and the
  // one that a `w` descriptor has to carry.
  widths: number[]
  animated?: boolean
  // "Canon EOS R5", from the manifest's EXIF via cameraLabel(). Absent when the file
  // carried no camera model.
  camera?: string
  // Lightroom keywords on the approved list in lib/tags.ts. Absent when there are none.
  tags?: string[]
}

// The EXIF block derive-sizes.mjs writes into each manifest entry. Only the fields read
// here are declared -- the rest (lens, exposure, GPS) never leaves the server.
interface ManifestExif {
  make?: string
  model?: string
}

// A photo as the manifest file stores it, before indexPhotos() trims it for the browser.
export interface ManifestPhoto extends Omit<PhotoMeta, 'camera' | 'tags'> {
  exif?: ManifestExif
  // Every Lightroom keyword, approved or not. Server-side only.
  keywords?: string[]
  // The original's SHA-256, and the same less its keywords and export date, which
  // derive-sizes --changed compares. Never sent to the page.
  sha256?: string
  imageHash?: string
}

export interface AlbumManifest {
  year: string
  formats: string[]
  avifMinWidth: number | null
  photos: ManifestPhoto[]
}

// Keyed by the filename without its extension, which is what the manifest records and what
// an S3 key ends with. Album keys look like '2025/200px/20250102-202907-9243.webp'.
export type PhotoIndex = Record<string, PhotoMeta>

export const photoSlug = (key: string) => (key.split('/').pop() ?? key).replace(/\.[^.]+$/, '')

// Makers write their legal name into Make: "NIKON CORPORATION", "OLYMPUS IMAGING CORP.".
const CORPORATE_SUFFIX = /[\s,]+(imaging\s+)?(corporation|corp\.?|company|co\.?,?\s*ltd\.?)$/i

// "Canon" + "Canon EOS R5" -> "Canon EOS R5"; "FUJIFILM" + "X100V" -> "FUJIFILM X100V".
// Some makers repeat the brand in Model and some don't, so the brand is only prepended
// when Model lacks it.
export function cameraLabel(exif: ManifestExif | undefined): string | null {
  const model = exif?.model?.trim()
  if (!model) return null

  const make = exif?.make?.trim().replace(CORPORATE_SUFFIX, '') ?? ''
  if (!make || model.toLowerCase().startsWith(make.toLowerCase())) return model
  return `${make} ${model}`
}

// Runs in getServerSideProps, so whatever it returns is serialised into the page. It
// copies only what the grid, lightbox and filters read: the manifest's EXIF includes GPS
// coordinates for every photo, and passing entries through whole would ship them all.
// Keywords are narrowed to the approved list for the same reason.
// Keys are omitted rather than set to undefined, which Next refuses to serialise.
export function indexPhotos(manifest: AlbumManifest | null): PhotoIndex {
  if (!manifest) return {}

  const index: PhotoIndex = {}
  for (const { name, width, height, tiers, widths, animated, exif, keywords } of manifest.photos) {
    const camera = cameraLabel(exif)
    const tags = approvedTags(keywords)
    index[name] = {
      name,
      width,
      height,
      tiers,
      widths,
      ...(animated ? { animated: true } : {}),
      ...(camera ? { camera } : {}),
      ...(tags.length ? { tags } : {}),
    }
  }
  return index
}

// The one place a tier URL is built. Everything -- grid srcset, <img> fallback, lightbox
// slides -- goes through here so the key prefix cannot be applied in some paths and
// forgotten in others.
export const tierUrl = (year: string, tier: number, name: string, format: string) =>
  assetUrl(prefixed(`${year}/${tier}px/${name}.${format}`))

// The home page's micro grid tiles are 34x24 CSS px; see the 120 entry in WIDTHS in
// scripts/derive-sizes.mjs for why this number and not a smaller one.
export const THUMB_TIER = 120

// Album keys look like 'v2/2025/200px/20250102-202907-9243.webp'. Only a still in the
// 200px folder has a sibling in the thumb tier -- clips live under video/webp and never
// entered the ladder -- so anything else gets null and the caller keeps its own URL.
const STILL_KEY_RE = /(\d{4})\/200px\/([^/]+)\.webp$/

export function thumbUrl(key: string): string | null {
  const match = STILL_KEY_RE.exec(key)
  return match ? tierUrl(match[1], THUMB_TIER, match[2], 'webp') : null
}

export function srcSetFor(
  year: string,
  photo: PhotoMeta,
  format: 'webp' | 'avif',
  avifMinWidth: number | null
): string | null {
  // No AVIF for clips: the generator emits animated WebP only, because animated AVIF
  // encodes far slower and is worse supported.
  if (format === 'avif' && photo.animated) return null

  const entries: string[] = []
  photo.tiers.forEach((tier, i) => {
    // AVIF is not written below this width -- its container overhead makes it larger than
    // the WebP at thumbnail sizes -- so advertising it there would 404.
    if (format === 'avif' && avifMinWidth != null && tier < avifMinWidth) return

    const width = photo.widths[i]
    if (!width) return
    entries.push(`${tierUrl(year, tier, photo.name, format)} ${width}w`)
  })

  return entries.length ? entries.join(', ') : null
}

// The grid gives every tile a fixed height (50vh) and lets flex-grow justify the row, so a
// tile's WIDTH follows from its aspect ratio rather than from the viewport. That is why
// `sizes` is expressed in vh: a portrait needs roughly half the pixels of a landscape
// beside it, and a single shared value would over-serve every portrait in the album.
//
// Below the 768px breakpoint the layout switches to one column at width:100%.
const DESKTOP_TILE_VH = 50

// flex-grow stretches each tile to fill out its row, so the real width runs a little over
// height x aspect. Measured across typical rows this is 5-15%; the allowance rounds up
// because guessing low costs visible softness while guessing high usually lands on the same
// rung of the ladder anyway.
const JUSTIFY_ALLOWANCE = 1.2

export function sizesFor(photo: Pick<PhotoMeta, 'width' | 'height'>): string {
  const aspect = photo.width / photo.height
  const desktopVh = (DESKTOP_TILE_VH * aspect * JUSTIFY_ALLOWANCE).toFixed(1)

  return `(max-width: 768px) 100vw, ${desktopVh}vh`
}

// Plain `src` for the <img> inside a <picture>: what a browser that ignores srcset would
// load. Aims at the middle of the ladder rather than the top so that fallback is not also
// the most expensive file in the set.
const FALLBACK_TARGET = 1200

export function fallbackSrc(year: string, photo: PhotoMeta): string {
  const tier =
    photo.tiers.find((t) => t >= FALLBACK_TARGET) ?? photo.tiers[photo.tiers.length - 1] ?? 200

  return tierUrl(year, tier, photo.name, 'webp')
}

// Largest available rung, for the lightbox.
export function largestTier(year: string, photo: PhotoMeta, format: 'webp' | 'avif' = 'webp') {
  const tier = photo.tiers[photo.tiers.length - 1]
  return tierUrl(year, tier, photo.name, format)
}

// --- clips ------------------------------------------------------------------------
//
// Written by scripts/derive-clips.mjs to v2/{year}/video/manifest.json: its own file, so
// that script and derive-sizes.mjs can each re-run without clobbering the other's output.

// A set of MP4s at several sizes: longest-edge folder names, e.g. [400, 800, 1200], and
// parallel to them the real pixel width of each file.
export interface ClipLadder {
  tiers: number[]
  widths: number[]
}

// One of a clip's grid loops, under loop/{N}s/: `duration` seconds cut from the middle of the
// clip at `start`, silent, with posters of its first frame under loop/{N}s/poster/. 400 is
// always among its tiers and 200 among the posters'.
export interface ClipLoop extends ClipLadder {
  start: number
  duration: number
  posterTiers: number[]
  posterWidths: number[]
}

// A clip as the manifest records it.
export interface ClipRecord {
  name: string
  // Display size, after rotation. The tiers are fitted to it.
  width: number
  height: number
  fps: number
  // Whether the full copy has sound. A loop never does.
  audio: boolean
  // The whole clip, for the lightbox, under full/{tier}px/. 800 is always present.
  full: ClipLadder & { duration: number }
  // Every loop length encoded, keyed by seconds ("8", "12", ...).
  loops: Record<string, ClipLoop>
  // The source's SHA-256, which derive-clips --changed compares. Never sent to the page.
  sha256?: string
}

export interface ClipManifest {
  year: string
  clips: ClipRecord[]
}

// A clip as the page gets it: the record with one loop chosen, flattened in, so the page is
// sent one loop rather than four. `loop` is that loop's length, which names its folder.
export interface ClipMeta extends ClipLoop {
  name: string
  width: number
  height: number
  fps: number
  audio: boolean
  full: ClipLadder & { duration: number }
  loop: number
}

export type ClipIndex = Record<string, ClipMeta>

// The loop the grid plays when CLIP_LOOP_SECONDS is unset or not a length the manifest has.
// Chosen with Karl in December 2026 from 8, 12, 20 and 24.
export const DEFAULT_LOOP_SECONDS = 12

// Indexes the manifest by name with the `loopSeconds` loop chosen for each clip. A clip that
// lacks that length -- encoded with a narrower --loops -- gets the nearest one it has, the
// shorter on a tie. A clip with no loop at all is left out and renders as a bare video.
export function indexClips(manifest: ClipManifest | null, loopSeconds: number): ClipIndex {
  if (!manifest) return {}

  const index: ClipIndex = {}
  // Fields picked by name, as indexPhotos() does, so a field the script adds to the private
  // manifest (the source's hash, say) never reaches the browser by default.
  for (const { name, width, height, fps, audio, full, loops } of manifest.clips) {
    const lengths = Object.keys(loops ?? {})
      .map(Number)
      .sort((x, y) => Math.abs(x - loopSeconds) - Math.abs(y - loopSeconds) || x - y)
    if (!lengths.length) continue
    index[name] = { name, width, height, fps, audio, full, ...loops[String(lengths[0])], loop: lengths[0] }
  }
  return index
}

const clipDir = (year: string, clip: ClipMeta) => `${year}/video/loop/${clip.loop}s`

export const clipUrl = (year: string, clip: ClipMeta, tier: number) =>
  assetUrl(prefixed(`${clipDir(year, clip)}/${tier}px/${clip.name}.mp4`))

const fullClipUrl = (year: string, clip: ClipMeta, tier: number) =>
  assetUrl(prefixed(`${year}/video/full/${tier}px/${clip.name}.mp4`))

// A poster is its loop's first frame, so each loop length has its own.
export const posterUrl = (year: string, clip: ClipMeta, tier: number) =>
  assetUrl(prefixed(`${clipDir(year, clip)}/poster/${tier}px/${clip.name}.webp`))

export function posterSrcSet(year: string, clip: ClipMeta): string {
  return clip.posterTiers
    .map((tier, i) => `${posterUrl(year, clip, tier)} ${clip.posterWidths[i]}w`)
    .join(', ')
}

// The poster tile's plain `src`, aimed mid-ladder as fallbackSrc() is for photos.
export function posterFallback(year: string, clip: ClipMeta): string {
  const tier =
    clip.posterTiers.find((t) => t >= 800) ?? clip.posterTiers[clip.posterTiers.length - 1]
  return posterUrl(year, clip, tier)
}

export const smallestPoster = (year: string, clip: ClipMeta) =>
  posterUrl(year, clip, clip.posterTiers[0])

export const largestPoster = (year: string, clip: ClipMeta) =>
  posterUrl(year, clip, clip.posterTiers[clip.posterTiers.length - 1])

// Device pixels are capped at 1.5x per CSS pixel, not the screen's full 2x or 3x. Motion
// hides softness that a still would show, and a clip is the heaviest thing on the page.
const CLIP_DPR_CAP = 1.5

// Which MP4 a grid tile of `cssWidth` CSS pixels should load: the smallest tier at least
// that wide in device pixels, otherwise the largest there is. A <video> has no srcset, so
// this is the clip's equivalent of `sizes`, evaluated once against the real tile.
//
// Width is what is compared, as a photo's srcset does, and widths come from the manifest
// rather than the tier name: a 9:16 clip's 400px file is 226 wide.
export function clipTierFor(ladder: ClipLadder, cssWidth: number, dpr: number): number {
  const needed = cssWidth * Math.min(Math.max(dpr || 1, 1), CLIP_DPR_CAP)
  const i = ladder.widths.findIndex((w) => w >= needed)
  return ladder.tiers[i === -1 ? ladder.tiers.length - 1 : i]
}

// The grid's mobile breakpoint, and the CSS width of a phone it assumes when there is no
// tile to measure: an iPhone at 390, the most common family phone.
const NARROW_QUERY = '(max-width: 768px)'
const PHONE_CSS_WIDTH = 390

// The lightbox's <source> list for a clip: the whole clip, from full/. A wide screen gets the
// top tier. A narrow one gets what a
// full-width phone tile would pick: 800 for a landscape clip, still 1200 for a portrait,
// whose 800 file is only 450 wide. The browser takes the first <source> whose `media`
// matches, once, when the slide loads. A <video> has no srcset, so this is the only way to
// choose by screen.
//
// The full files are progressive MP4s with the index up front, fetched by range as they
// play, so a long clip costs what is watched plus the browser's read-ahead.
export function clipSources(year: string, clip: ClipMeta) {
  const top = clip.full.tiers[clip.full.tiers.length - 1]
  const narrow = clipTierFor(clip.full, PHONE_CSS_WIDTH, CLIP_DPR_CAP)
  const sources: { src: string; type: string; media?: string }[] = []
  if (narrow !== top) sources.push({ src: fullClipUrl(year, clip, narrow), type: 'video/mp4', media: NARROW_QUERY })
  sources.push({ src: fullClipUrl(year, clip, top), type: 'video/mp4' })
  return sources
}
