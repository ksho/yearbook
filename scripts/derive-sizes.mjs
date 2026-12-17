#!/usr/bin/env node
//
// Builds the responsive size ladder for one album year.
//
//   node scripts/derive-sizes.mjs ~/Pictures/yearbook/2025 --out ./build/2025
//
// Reads   <src>/originals/*  (or <src>/* directly, if there is no originals/ folder)
// Writes  <out>/200px/name.webp   <out>/200px/name.avif   ...
//         <out>/poster/800px/name.webp   (animated sources only)
//         <out>/manifest.json
//
// Output basenames drop the original extension, so 'IMG_1286.HEIC' becomes
// 'IMG_1286.webp'. That matters: getImageUrlBySize() in components/AlbumContent.tsx
// builds every other size by string-replacing '200px' in the key and keeping the
// filename as-is, so a photo's name has to be identical across every tier.
//
// Safe to re-run. Outputs that already exist and are newer than their original are
// skipped, so an interrupted run resumes where it stopped and adding one new photo
// costs one photo's worth of work.
//
// --changed goes by content instead of dates: an original whose bytes match the SHA-256
// the manifest recorded is skipped without being decoded, however new its file is, and the
// outputs of an original that is gone are deleted. See CHANGED below.

import { webcrypto } from 'node:crypto'
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { basename, extname, join, resolve } from 'node:path'
import { availableParallelism } from 'node:os'

const require = createRequire(import.meta.url)

// Performance cores only. On an M4 Max availableParallelism() reports 16, but four of
// those are efficiency cores at roughly a third of the speed. Measured on 24 AVIF encodes
// at 1600px: pool 4 -> 0.83 img/s, 8 -> 1.24, 12 -> 1.55, 16 -> 1.47, 20 -> 1.58. Twelve
// is the knee, and it is exactly the performance-core count; past it the extra threads
// only add heat, which on a laptop costs throughput rather than buying it.
function performanceCores() {
  if (process.platform !== 'darwin') return availableParallelism()
  try {
    const n = Number(execFileSync('sysctl', ['-n', 'hw.perflevel0.logicalcpu'], { encoding: 'utf8' }).trim())
    return Number.isInteger(n) && n > 0 ? n : availableParallelism()
  } catch {
    return availableParallelism()
  }
}

const DEFAULT_CONCURRENCY = performanceCores()

// This has to happen before the first task hits libuv's thread pool, because the pool is
// sized once, lazily, on first use and never resized. Module scope is early enough --
// importing sharp does not touch it.
//
// Without this the default pool is FOUR threads, and since sharp dispatches every
// operation onto it, the worker pool below can have any number of photos in flight and
// still only ever run four at once. Measured on this machine: 4.0x parallelism against a
// 16-core chip, half the CPU sitting idle, for the whole of the first 2025 backfill.
// Setting it lifted the same work from 4.0x to 11.3x.
const requestedConcurrency = process.argv.indexOf('--concurrency')
const concurrencyArg = requestedConcurrency > -1 ? Number(process.argv[requestedConcurrency + 1]) : NaN
process.env.UV_THREADPOOL_SIZE ??= String(
  Number.isInteger(concurrencyArg) && concurrencyArg > 0 ? concurrencyArg : DEFAULT_CONCURRENCY
)

const sharp = require('sharp')
const ExifReader = require('exifreader')

// The ladder. 200/1000/2000/3000 is what the bucket held before this script existed;
// the gaps at 400/800/1200/1600 are where photos actually render. A 3:2 landscape in
// the album grid is ~675 CSS px on a 1440px laptop and ~390 on a phone, so almost
// every real request wants something between 400 and 1600 -- the old ladder forced
// those to round up to 2000 and eat ~294 KB apiece.
//
// 1000px is deliberately absent: it exists only for the pre-2014 years and is
// redundant with 800/1200 going forward. Nothing deletes it, it just stops growing.
//
// 120 is for the home page's micro grid, whose tiles are 34x24 CSS px (28x20 on a
// phone). object-fit: cover means a portrait in one of those landscape tiles has to fill
// its full width, so a 2x screen needs a longest edge of ~102 and a 3x phone ~126; 120
// covers the first and is near enough on the second. Measured over 60 photos it averages
// 3.6 KB against 8 KB at 200, and the grid loads 72 of them per year. Anything smaller --
// 64 or 40 -- is visibly soft on any retina screen. Nothing in the album grid renders
// this small, so the browser never picks it there.
const WIDTHS = [120, 200, 400, 800, 1200, 1600, 2000, 3000]

// Both formats go in the same folder so a <picture> element can swap extensions and
// getImageUrlBySize() keeps working unchanged for the .webp fallback.
const FORMATS = ['webp', 'avif']

// Quality numbers are NOT comparable between these two codecs, or to the JPEG quality in
// the Lightroom export presets. The only way to set them is to measure, so these come
// from a ssimulacra2 sweep over four photos spanning the size range of the 2025 album,
// scored at 2000px against the live CloudFront files as a baseline:
//
//   PROD (live)   68.56   408 KB      <- what the album serves today
//   webp q75      68.09   371 KB       -9%   matches prod
//   webp q80      72.89   453 KB      +11%
//   avif q50      65.62   216 KB      -47%   BELOW prod quality
//   avif q55      68.77   261 KB      -36%   matches prod
//   avif q60      72.32   322 KB      -21%
//   avif q65      74.21   365 KB      -11%
//
// (ssimulacra2: 70 = high quality, artifacts not noticeable in normal viewing; 90 =
// indistinguishable at 1:1.)
//
// AVIF is q60, not the q50 this file shipped with first. At q50 AVIF scored 65.6 against
// WebP's 72.9, so the format ~95% of viewers actually receive was the worse-looking one,
// and the "AVIF is 51% smaller" figure that came out of comparing them was mostly a
// quality drop rather than compression. Quality-matched, AVIF's real advantage is ~20%.
//
// At these settings both formats land above what production looks like now, and the AVIF
// is still 21% lighter than the file it replaces.
//
// AVIF effort is 3, well below the maximum of 9, and that is the single largest lever on
// how long a backfill takes -- AVIF is roughly 80% of the encode work. Measured over five
// photos at q60, against effort 4:
//
//          time    size    ssimulacra2
//    800px  -66%     +0%      -0.88
//   1600px  -75%     +1%      -0.65
//   3000px  -71%     +3%      -0.09
//
// Two thirds to three quarters of the time for one to three percent of the bytes and a
// sub-point score change, on a scale where meaningful steps are about five points.
//
// Effort 2 is faster still but the curve has turned by then: +7% size at 3000px and -1.04
// score at 800px. And going the other way is pure waste -- effort 5 costs 28-39% more time
// than 4 for identical size and score, and effort 6 measured LARGER than effort 4.
const ENCODE = {
  webp: { quality: 80, effort: 6, smartSubsample: true },
  avif: { quality: 60, effort: 3, chromaSubsampling: '4:2:0' },
}

// AVIF carries a fixed container overhead that stops paying for itself on thumbnails.
// Measured on the 200px tier it came out LARGER than the WebP (487 vs 462 bytes), while
// at 400px it was already less than half (653 vs 1532). Below this width, WebP only.
const AVIF_MIN_WIDTH = 400

// Animated sources (GIF, animated WebP) get a shorter ladder and WebP only.
//
// Every frame pays the full resize and encode, so an animated file is roughly
// frame-count times the cost and size of a still at the same width -- a 12-second clip
// at 12fps is ~144 frames. Past this width the result is larger than the video it came
// from and nothing in the grid renders it that big anyway. The existing ffmpeg recipe in
// CLAUDE.md already tops out at 1000px, so this is consistent with what is in the bucket.
//
// No AVIF: animated AVIF encodes far slower than animated WebP and browser support for
// it is meaningfully worse than for the still format.
const ANIMATED_MAX_WIDTH = 1200
const ANIMATED_FORMATS = ['webp']

// Off by default: the grid plays clips continuously, so a still first frame is a file
// nobody ever fetches. Kept behind --posters because the same frame is what an og:image
// or a share preview would need, and those can't be animated.

// A light unsharp mask on the small tiers. Downscaling averages detail away, and
// thumbnails read as soft without it. Left off above this width because full-size
// photos are already sharp and it only adds bytes.
const SHARPEN_AT_OR_BELOW = 800
const SHARPEN = { sigma: 0.6 }

// Tiers below this width carry no EXIF, whatever --exif says. Nobody reads camera data
// off a 34px thumbnail, and even with the embedded preview stripped the block is ~0.8 KB:
// a fifth of a 120px file. Rotation is already baked into the pixels by then, so dropping
// the orientation tag along with the rest changes nothing. The ICC profile is separate
// and still carried -- see keepIcc.
const EXIF_MIN_WIDTH = 200

// Guards against a decompression bomb in the source folder. 500 MP is far above any real
// camera and far below anything that would exhaust memory.
const LIMIT_INPUT_PIXELS = 500_000_000

const SOURCE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.tif', '.tiff', '.heic', '.heif', '.webp', '.gif'])

const EXIF_MODES = new Set(['all', 'camera', 'none'])

function parseArgs(argv) {
  const opts = {
    dir: null,
    out: null,
    year: null,
    force: false,
    changed: false,
    dryRun: false,
    concurrency: DEFAULT_CONCURRENCY,
    formats: FORMATS,
    widths: WIDTHS,
    exif: 'all',
    posters: false,
  }

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--force') opts.force = true
    else if (arg === '--changed') opts.changed = true
    else if (arg === '--posters') opts.posters = true
    else if (arg === '--dry-run') opts.dryRun = true
    else if (arg === '--out') opts.out = argv[++i]
    else if (arg === '--year') opts.year = argv[++i]
    else if (arg === '--exif') opts.exif = argv[++i]
    else if (arg === '--concurrency') opts.concurrency = Number(argv[++i])
    else if (arg === '--formats') opts.formats = argv[++i].split(',').map((f) => f.trim())
    else if (arg === '--widths') opts.widths = argv[++i].split(',').map((w) => Number(w.trim()))
    else if (arg.startsWith('-')) throw new Error(`unknown flag: ${arg}`)
    else if (!opts.dir) opts.dir = arg
    else throw new Error(`unexpected argument: ${arg}`)
  }

  if (!opts.dir) {
    console.error('usage: node scripts/derive-sizes.mjs <src-dir> [options]')
    console.error('')
    console.error('  <src-dir>              folder of originals, or a folder containing originals/')
    console.error('  --out <dir>            where to write the tiers (default: alongside the source)')
    console.error('  --year <name>          manifest label (default: the source folder name)')
    console.error('  --exif all|camera|none what to embed in the derivatives (default: all)')
    console.error('                           all    -- everything, including GPS coordinates')
    console.error('                           camera -- camera, lens and exposure; no GPS')
    console.error('                           none   -- strip it')
    console.error('  --widths 400,800       override the size ladder')
    console.error('  --formats webp         override output formats (webp,avif)')
    console.error('  --concurrency N        photos in flight at once (default: one per performance core)')
    console.error('  --posters              also emit a still first frame for animated sources')
    console.error('  --changed              go by content, not dates: skip originals whose bytes are')
    console.error('                           unchanged, and delete the outputs of originals that are gone')
    console.error('  --force                rebuild outputs that already exist')
    console.error('  --dry-run              report what would be written or deleted, change nothing')
    process.exit(1)
  }

  if (opts.force && opts.changed) throw new Error('--force and --changed do not mix: --force rebuilds everything')

  if (opts.formats.some((f) => !ENCODE[f])) throw new Error(`formats must be one of: ${Object.keys(ENCODE).join(', ')}`)
  if (opts.widths.some((w) => !Number.isInteger(w) || w < 1)) throw new Error('widths must be positive integers')
  if (!EXIF_MODES.has(opts.exif)) throw new Error(`--exif must be one of: ${[...EXIF_MODES].join(', ')}`)
  if (!Number.isInteger(opts.concurrency) || opts.concurrency < 1) throw new Error('--concurrency must be a positive integer')

  opts.widths.sort((a, b) => a - b)
  return opts
}

// --- metadata -------------------------------------------------------------------

const rational = (tag) => (Array.isArray(tag?.value) && tag.value.length === 2 ? tag.value[0] / tag.value[1] : undefined)
const scalar = (tag) => (Array.isArray(tag?.value) ? tag.value[0] : tag?.value)

function readTags(buffer) {
  try {
    return ExifReader.load(buffer, { expanded: true })
  } catch {
    return null
  }
}

// Pulls the fields worth keeping into a plain object. This goes into manifest.json
// regardless of --exif, because the manifest is the copy the site can actually use --
// rendering "iPhone 15 Pro, 24mm, f/1.8, 1/250s" under a photo means reading a JSON file
// server-side, not parsing EXIF out of a binary in the browser.
function readMetadata(tags) {
  if (!tags) return null

  const exif = tags.exif ?? {}
  const gps = tags.gps ?? {}

  const info = {
    make: exif.Make?.description,
    model: exif.Model?.description,
    lens: exif.LensModel?.description,
    fNumber: rational(exif.FNumber),
    exposureTime: exif.ExposureTime?.description,
    iso: scalar(exif.ISOSpeedRatings) ?? scalar(exif.PhotographicSensitivity),
    focalLength: rational(exif.FocalLength),
    focalLength35mm: scalar(exif.FocalLengthIn35mmFilm),
    takenAt: exif.DateTimeOriginal?.description,
    utcOffset: exif.OffsetTimeOriginal?.description,
    latitude: gps.Latitude,
    longitude: gps.Longitude,
    // exifreader's convenience gps section only decodes Latitude and Longitude --
    // altitude stays behind in the raw exif block as a rational.
    altitude: rational(exif.GPSAltitude),
  }

  // Drop the keys the file simply didn't carry, so the manifest stays readable.
  for (const [k, v] of Object.entries(info)) if (v === undefined || v === null || v === '') delete info[k]
  return Object.keys(info).length ? info : null
}

// Lightroom keywords. They are not EXIF: Lightroom writes them to XMP (dc:subject) and
// IPTC (Keywords), and keepExif() drops both, so the manifest is the only place they
// survive. That is deliberate -- the tier files are public, and keywords can hold names
// and addresses. The site shows only the ones on the approved list in lib/tags.ts.
//
// XMP parsing needs @xmldom/xmldom, an optional dependency of exifreader. Without it the
// XMP block is skipped silently and only the IPTC copy is read.
function readKeywords(tags) {
  if (!tags) return []

  const words = [
    ...[].concat(tags.xmp?.subject?.value ?? []).map((v) => v?.description ?? v?.value),
    ...[].concat(tags.iptc?.Keywords ?? []).map((v) => v?.description),
  ]
  const seen = new Set()
  for (const word of words) {
    if (typeof word === 'string' && word.trim()) seen.add(word.trim())
  }
  return [...seen]
}

// The --exif camera dict. Rebuilding the tags by hand is the only way to keep the
// camera fields while dropping GPS: sharp's keepExif() is all-or-nothing, and there is
// no "keep everything except this IFD" option.
//
// Tag names here are the EXIF spec's, not exifreader's -- notably ISOSpeedRatings, which
// silently does nothing if you spell it ISO. Values must be strings.
function cameraExif(info) {
  if (!info) return null

  const ifd0 = {}
  const ifd2 = {}
  if (info.make) ifd0.Make = String(info.make)
  if (info.model) ifd0.Model = String(info.model)
  if (info.lens) ifd2.LensModel = String(info.lens)
  if (info.fNumber) ifd2.FNumber = String(info.fNumber)
  if (info.iso) ifd2.ISOSpeedRatings = String(info.iso)
  if (info.focalLength) ifd2.FocalLength = String(info.focalLength)
  if (info.focalLength35mm) ifd2.FocalLengthIn35mmFilm = String(info.focalLength35mm)
  if (info.takenAt) ifd2.DateTimeOriginal = String(info.takenAt)
  if (info.utcOffset) ifd2.OffsetTimeOriginal = String(info.utcOffset)

  // ExposureTime has to go in as decimal seconds; '1/250' is not parsed.
  if (info.exposureTime && info.exposureTime.includes('/')) {
    const [n, d] = info.exposureTime.split('/').map(Number)
    if (d) ifd2.ExposureTime = String(n / d)
  } else if (info.exposureTime) {
    ifd2.ExposureTime = String(info.exposureTime)
  }

  if (!Object.keys(ifd0).length && !Object.keys(ifd2).length) return null
  return { IFD0: ifd0, IFD2: ifd2 }
}

// Strips IFD1 -- the embedded thumbnail preview -- out of a JPEG's Exif APP1 segment by
// zeroing IFD0's "next IFD" pointer. Everything worth keeping (IFD0, ExifIFD, GPS,
// MakerNote) hangs off IFD0 and is untouched; verified by dumping the output tags.
//
// This is not a micro-optimisation. Every original exported from Lightroom carries one,
// averaging 17 KB, and neither keepExif() nor withExif() drops it -- libvips copies IFD1
// through regardless. Left in, that preview is duplicated into all 13 derivatives of every
// photo: ~127 MB for 2025 alone, and on a 200px tile it outweighs the actual image 4:1.
//
// Returns the buffer unchanged for anything that isn't a JPEG with an Exif segment.
function dropExifThumbnail(buffer) {
  if (buffer.length < 4 || buffer[0] !== 0xff || buffer[1] !== 0xd8) return buffer

  let i = 2
  while (i < buffer.length - 4) {
    if (buffer[i] !== 0xff) return buffer

    const marker = buffer[i + 1]
    // Start of scan -- image data from here on, no more metadata segments.
    if (marker === 0xda) return buffer

    const len = buffer.readUInt16BE(i + 2)
    if (len < 2 || i + 2 + len > buffer.length) return buffer

    if (marker === 0xe1 && buffer.toString('latin1', i + 4, i + 10) === 'Exif\0\0') {
      const tiff = i + 10
      const byteOrder = buffer.toString('latin1', tiff, tiff + 2)
      if (byteOrder !== 'II' && byteOrder !== 'MM') return buffer

      const le = byteOrder === 'II'
      const readU32 = (o) => (le ? buffer.readUInt32LE(o) : buffer.readUInt32BE(o))
      const readU16 = (o) => (le ? buffer.readUInt16LE(o) : buffer.readUInt16BE(o))

      const ifd0 = tiff + readU32(tiff + 4)
      if (ifd0 + 2 > buffer.length) return buffer

      // 2-byte entry count, then that many 12-byte entries, then the 4-byte IFD1 pointer.
      const nextIfdPointer = ifd0 + 2 + readU16(ifd0) * 12
      if (nextIfdPointer + 4 > i + 2 + len) return buffer

      const patched = Buffer.from(buffer)
      if (le) patched.writeUInt32LE(0, nextIfdPointer)
      else patched.writeUInt32BE(0, nextIfdPointer)
      return patched
    }

    i += 2 + len
  }

  return buffer
}

// True when the embedded profile is plain sRGB, which is the one case where dropping it
// changes nothing: an untagged image is interpreted as sRGB by every browser. Worth doing
// because the profile Lightroom embeds is 3144 bytes, on every derivative of every photo.
//
// Anything else -- Display P3, Adobe RGB, ProPhoto -- has to keep its profile or the
// colours shift, so the check is deliberately positive-match rather than a denylist.
function isPlainSrgb(icc) {
  if (!icc) return false
  const text = icc.toString('latin1')
  return text.includes('sRGB IEC61966-2.1') || text.includes('sRGB built-in')
}

// --- derivation -----------------------------------------------------------------

// Each tier is resized from the original rather than cascaded down from the tier above
// it. Cascading would be faster but compounds resampling error, and the brief here is
// quality over encode time. The cost is smaller than it looks: libvips shrink-on-load
// decodes JPEGs straight at 1/2, 1/4 or 1/8 scale, so the small tiers never pay for a
// full-resolution decode.
async function deriveOne({ buffer, width, format, outPath, animated, exifMode, exifDict, firstFrameOnly, keepIcc }) {
  let pipeline = sharp(buffer, {
    limitInputPixels: LIMIT_INPUT_PIXELS,
    // Without this an animated source is silently flattened to its first frame --
    // verified: a 4-page WebP came back with pages undefined and 294 bytes.
    animated: animated && !firstFrameOnly,
  })
    // No argument means "apply whatever the EXIF orientation tag says". Without it
    // every photo shot in portrait comes out on its side. sharp resets the stored
    // orientation tag to 1 afterwards, so this does not double-rotate even when the
    // EXIF block is preserved below -- verified against an Orientation=6 source.
    .rotate()
    // Longest edge, not width -- fit:'inside' with both dimensions set bounds the larger
    // side. A 3024x4032 portrait becomes 1500x2000 in the 2000px tier, not 2000x2667.
    //
    // This matches the Lightroom presets the bucket was built with, so the new tiers line
    // up with the ones already there. It also suits the layout: the grid sizes tiles by
    // height (50vh), so a portrait is height-constrained and gains nothing from the extra
    // width -- generating it by width was provisioning 1.78x the pixels for free.
    //
    // srcset stays exact because the w descriptor comes from the manifest, not the folder
    // name: actual width is `min(tier, round(tier * width / height))`.
    .resize(width, width, { withoutEnlargement: true, fit: 'inside' })

  if (width <= SHARPEN_AT_OR_BELOW && !animated) pipeline = pipeline.sharpen(SHARPEN)

  // When the profile has to be carried, keepIccProfile() is the only correct way to do
  // it, and both alternatives are wrong. Cameras that shoot Display P3 hand sharp wide
  // gamut pixels; sharp's default strips the profile and leaves those values behind,
  // which browsers then read as sRGB and the colour shifts. withIccProfile('srgb') is
  // worse: measured on this setup it does NOT convert the pixels either, it just
  // relabels them, so the same wrong colours ship with a tag asserting they're right.
  //
  // keepIcc is false only when the source was already plain sRGB -- see isPlainSrgb().
  if (keepIcc) pipeline = pipeline.keepIccProfile()

  // Note that keepExif() carries GPS coordinates into every derivative, and these
  // objects are served from a public CloudFront distribution that the passphrase gate
  // does not cover. --exif camera is the same thing minus the location.
  if (exifMode === 'all') pipeline = pipeline.keepExif()
  else if (exifMode === 'camera' && exifDict) pipeline = pipeline.withExif(exifDict)

  return pipeline[format](ENCODE[format]).toFile(outPath)
}

// Read once (in processPhoto) and hand the same buffer to every tier. Seven tiers x two
// formats is fourteen decodes of this photo either way, but only one trip to disk.
async function readSource(raw, exifMode) {
  const meta = await sharp(raw, { limitInputPixels: LIMIT_INPUT_PIXELS }).metadata()

  // Patch the thumbnail out once, here, rather than in each of the thirteen derivations.
  // Pointless when the EXIF is being dropped wholesale anyway.
  const buffer = exifMode === 'none' ? raw : dropExifThumbnail(raw)

  // metadata() reports the stored dimensions, before EXIF rotation is applied.
  // Orientation values 5-8 are the 90-degree ones, where displayed width is stored height.
  const swapped = meta.orientation >= 5 && meta.orientation <= 8
  return {
    buffer,
    width: swapped ? meta.height : meta.width,
    height: swapped ? meta.width : meta.height,
    pages: meta.pages ?? 1,
    keepIcc: !isPlainSrgb(meta.icc),
  }
}

async function isFresh(outPath, sourceMtimeMs) {
  try {
    const out = await stat(outPath)
    return out.mtimeMs >= sourceMtimeMs
  } catch {
    return false
  }
}

async function exists(path) {
  try {
    await stat(path)
    return true
  } catch {
    return false
  }
}

// Web Crypto rather than createHash(), because its digest runs on libuv's thread pool and
// createHash() runs on the main thread. With two hashes over every byte of a year's originals,
// the main-thread version had the twelve workers queueing for it: a --changed run with
// nothing to do took 14 s on 2026 against 5 s with this.
const sha256 = async (buffer) => Buffer.from(await webcrypto.subtle.digest('SHA-256', buffer)).toString('hex')

// Byte sizes of the TIFF field types, by type number.
const TIFF_TYPE_BYTES = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8 }

// Lightroom writes the moment of export into IFD0's ModifyDate, and its OffsetTime and
// SubSecTime into the Exif IFD, so two exports of the same photo always differ there.
const EXPORT_DATE_TAGS = new Set([0x0132, 0x9010, 0x9290])
// The sub-IFDs whose tags travel with keepExif(): Exif, GPS, and Interop (inside Exif).
const SUB_IFD_POINTERS = new Set([0x8769, 0x8825, 0xa005])

// A JPEG Exif segment reduced to the tags that reach a tier file, as a buffer to hash: every
// entry of IFD0 and its Exif, GPS and Interop IFDs -- tag, type, count and value bytes -- less
// the export date. Not the segment itself, for two reasons found on 2026's re-export in
// December 2026, where 266 of 315 photos had identical pixels and a new keyword and still
// looked changed:
//
//   - IFD1, the embedded preview, came out a byte different on re-export (16740 vs 16739
//     bytes). dropExifThumbnail() strips it from every tier, so it is left out here too.
//   - That shifts the offsets of everything stored after it, so values are compared by
//     content, never by where they sit.
//
// Null when the segment does not parse cleanly; the caller then hashes it whole, which only
// makes the fingerprint stricter.
function exifTagsForFingerprint(segment) {
  const tiff = 10 // FF E1, two length bytes, then 'Exif\0\0'
  if (segment.length < tiff + 8) return null
  const order = segment.toString('latin1', tiff, tiff + 2)
  if (order !== 'II' && order !== 'MM') return null
  const le = order === 'II'
  const u16 = (o) => (le ? segment.readUInt16LE(o) : segment.readUInt16BE(o))
  const u32 = (o) => (le ? segment.readUInt32LE(o) : segment.readUInt32BE(o))

  const parts = [Buffer.from(order)]
  const seen = new Set()
  const visit = (ifd) => {
    const at = tiff + ifd
    if (seen.has(at) || at + 2 > segment.length) return false
    seen.add(at)
    for (let n = 0; n < u16(at); n++) {
      const entry = at + 2 + n * 12
      if (entry + 12 > segment.length) return false
      const tag = u16(entry)
      const header = Buffer.alloc(8)
      header.writeUInt16BE(tag, 0)
      header.writeUInt16BE(u16(entry + 2), 2)
      header.writeUInt32BE(u32(entry + 4), 4)
      if (SUB_IFD_POINTERS.has(tag)) {
        parts.push(header)
        if (!visit(u32(entry + 8))) return false
        continue
      }
      if (EXPORT_DATE_TAGS.has(tag)) continue
      const size = (TIFF_TYPE_BYTES[u16(entry + 2)] ?? 1) * u32(entry + 4)
      const value = size <= 4 ? entry + 8 : tiff + u32(entry + 8)
      if (value + size > segment.length) return false
      parts.push(header, segment.subarray(value, value + Math.max(size, 0)))
    }
    return true
  }
  return visit(u32(tiff + 4)) ? Buffer.concat(parts) : null
}

// The original's fingerprint less the metadata that never reaches a tier file: a SHA-256 of
// the JPEG without its XMP (APP1 'http://ns.adobe.com/...') and IPTC (APP13) segments, and
// with its Exif segment reduced to the tags the tiers carry, less the export date (see
// exifTagsForFingerprint). Lightroom keeps keywords in exactly those two segments, and
// keepExif() drops both, so two originals with the same fingerprint produce the same tier
// files -- pixels and EXIF -- except that the tiers' own EXIF ModifyDate stays at the export
// that built them. That is what lets --changed take a keyword edit without re-encoding.
//
// The pixel data, the ICC profile and every other EXIF tag (orientation, camera, GPS) are all
// in it. Null for anything that is not a JPEG, or a JPEG that does not parse cleanly; those
// only ever compare by their full hash.
function imageFingerprint(raw) {
  if (raw.length < 4 || raw[0] !== 0xff || raw[1] !== 0xd8) return null
  const parts = [raw.subarray(0, 2)]
  const hash = { update: (part) => parts.push(part) }
  let i = 2
  while (i + 4 <= raw.length) {
    if (raw[i] !== 0xff) return null
    const marker = raw[i + 1]
    // Start of scan: the image data, to the end of the file.
    if (marker === 0xda) {
      hash.update(raw.subarray(i))
      return sha256(Buffer.concat(parts))
    }

    const len = raw.readUInt16BE(i + 2)
    if (len < 2 || i + 2 + len > raw.length) return null
    const segment = raw.subarray(i, i + 2 + len)
    const head = raw.toString('latin1', i + 4, Math.min(i + 4 + 36, i + 2 + len))
    const xmp = marker === 0xe1 && head.startsWith('http://ns.adobe.com/')
    if (marker === 0xe1 && head.startsWith('Exif\0\0')) hash.update(exifTagsForFingerprint(segment) ?? segment)
    else if (!xmp && marker !== 0xed) hash.update(segment)
    i += 2 + len
  }
  return null
}

// The tiers a photo of this size gets, each with the formats written at it. Shared by the
// encode and by --changed's check that an unchanged photo's files are all still there.
function planTiers(opts, width, height, animated) {
  const formats = animated ? ANIMATED_FORMATS.filter((f) => opts.formats.includes(f)) : opts.formats
  // Tiers are longest-edge, so what caps the ladder is the source's longest edge.
  const longestEdge = Math.max(width, height)
  const maxTier = animated ? Math.min(longestEdge, ANIMATED_MAX_WIDTH) : longestEdge

  const plan = []
  for (const tier of opts.widths) {
    // Skip rather than clamp. withoutEnlargement would happily emit a 1200px file into
    // the 2000px folder, leaving two tiers that are byte-for-byte identical and a srcset
    // offering the browser a choice that isn't one.
    if (tier > maxTier) continue

    // AVIF is skipped below AVIF_MIN_WIDTH, so with --formats avif on its own the small
    // tiers produce nothing at all. Work out what this width actually yields before
    // recording it, or the manifest advertises a tier with no file behind it.
    const tierFormats = formats.filter((f) => !(f === 'avif' && tier < AVIF_MIN_WIDTH))
    if (tierFormats.length) plan.push({ width: tier, formats: tierFormats })
  }
  return plan
}

const outputPaths = (opts, outDir, name, plan, animated) =>
  plan.flatMap(({ width, formats }) => [
    ...formats.map((format) => join(outDir, `${width}px`, `${name}.${format}`)),
    ...(animated && opts.posters ? [join(outDir, 'poster', `${width}px`, `${name}.webp`)] : []),
  ])

// CHANGED. With --changed, whether a photo needs work is decided by its bytes, not its
// file dates. Lightroom rewrites every file on a re-export, changed or not, so going by
// dates re-encoded a whole year for one edited photo; and a copy or a restore from backup
// can leave a file older than outputs it no longer matches.
//
//   bytes match the manifest's sha256, every file there   skipped, not even decoded
//   only metadata differs (imageHash matches)             manifest entry re-read, no encode
//   either of those, some files missing                   only the missing files
//   image differs                                         every file rebuilt
//   no sha256 recorded yet (manifest from before this)    by date, as without the flag
//
// "Only metadata" is a re-export after adding or removing keywords: see imageFingerprint().
// The tier files would come out identical, so they are left alone -- not even their dates
// change, so the upload sync sends nothing -- and the manifest's keywords are re-read.
//
// Every run records both hashes, with or without the flag, so the first --changed run after
// this change falls back to dates and every later one has hashes to go by.
async function processPhoto(opts, sourceDir, outDir, entry, previous) {
  const sourcePath = join(sourceDir, entry)
  const name = basename(entry, extname(entry))
  const sourceStat = await stat(sourcePath)
  const raw = await readFile(sourcePath)
  const [hash, imageHash] = await Promise.all([sha256(raw), imageFingerprint(raw)])

  const sameBytes = opts.changed && previous?.sha256 === hash
  const sameImage = sameBytes || (opts.changed && imageHash !== null && previous?.imageHash === imageHash)
  if (sameImage) {
    const plan = planTiers(opts, previous.width, previous.height, Boolean(previous.animated))
    const planned = plan.map((t) => t.width)
    const complete =
      planned.length === previous.tiers?.length &&
      planned.every((w, i) => w === previous.tiers[i]) &&
      (await Promise.all(outputPaths(opts, outDir, name, plan, previous.animated).map(exists))).every(Boolean)
    if (complete) {
      // Only metadata changed: read it again. The EXIF is in the fingerprint, so `exif` comes
      // out the same; it is re-read anyway so that every field the manifest takes from the
      // metadata is current, not just the keywords.
      const tags = sameBytes || previous.animated ? null : readTags(raw)
      return {
        name,
        width: previous.width,
        height: previous.height,
        tiers: previous.tiers,
        widths: previous.widths,
        animated: Boolean(previous.animated),
        exif: tags ? readMetadata(tags) : (previous.exif ?? null),
        keywords: tags ? readKeywords(tags) : (previous.keywords ?? []),
        sha256: hash,
        imageHash,
        metadataOnly: !sameBytes,
        written: 0,
        bytes: 0,
      }
    }
  }

  const fresh = (outPath) => {
    if (opts.force) return false
    if (sameImage) return exists(outPath)
    if (opts.changed && previous?.sha256) return false
    return isFresh(outPath, sourceStat.mtimeMs)
  }

  const source = await readSource(raw, opts.exif)

  const animated = source.pages > 1
  const tags = animated ? null : readTags(source.buffer)
  const info = readMetadata(tags)
  const keywords = readKeywords(tags)
  const exifDict = opts.exif === 'camera' ? cameraExif(info) : null

  const tiers = []
  const probeFormats = []
  // Filled from whichever encode ran first for each tier -- see the note where it is used.
  const measured = new Map()
  let written = 0
  let bytes = 0

  const emit = async (width, format, outPath, firstFrameOnly) => {
    if (await fresh(outPath)) return
    if (opts.dryRun) {
      written++
      return
    }
    await mkdir(join(outPath, '..'), { recursive: true })
    const result = await deriveOne({
      buffer: source.buffer,
      width,
      format,
      outPath,
      animated,
      exifMode: width < EXIF_MIN_WIDTH ? 'none' : opts.exif,
      exifDict,
      firstFrameOnly,
      keepIcc: source.keepIcc,
    })
    written++
    bytes += result.size
    if (!firstFrameOnly && !measured.has(width)) measured.set(width, result.width)
  }

  for (const { width, formats: tierFormats } of planTiers(opts, source.width, source.height, animated)) {
    tiers.push(width)
    probeFormats.push(tierFormats[0])

    for (const format of tierFormats) {
      await emit(width, format, join(outDir, `${width}px`, `${name}.${format}`), false)
    }

    // Still first frames, only when asked for -- see the note at ANIMATED_MAX_WIDTH.
    //
    // These live under poster/ rather than beside the animation on purpose: listKeys()
    // in lib/photos.ts lists the prefix '{year}/200px' and filters by extension, so a
    // poster written into 200px/ would be enumerated as if it were a separate photo.
    if (animated && opts.posters) {
      await emit(width, 'webp', join(outDir, 'poster', `${width}px`, `${name}.webp`), true)
    }
  }

  // The real intrinsic width of each tier, which is what a srcset w descriptor has to
  // carry. It cannot be derived: tiers bound the longest edge, so a portrait's 2000px file
  // is 1500 wide, and libvips rounds half-to-even when it scales -- 200 x 1206/2144 lands
  // on 112 where Math.round predicts 113.
  //
  // toFile() already reports it, so the common path costs nothing. Only a tier that was
  // skipped as already-fresh needs reading off disk, which on a --force run never happens.
  const widths = []
  if (!opts.dryRun) {
    for (const [i, width] of tiers.entries()) {
      if (measured.has(width)) {
        widths.push(measured.get(width))
        continue
      }
      const existing = join(outDir, `${width}px`, `${name}.${probeFormats[i]}`)
      widths.push((await sharp(existing).metadata()).width)
    }
  }

  return {
    name,
    width: source.width,
    height: source.height,
    tiers,
    widths,
    animated,
    exif: info,
    keywords,
    sha256: hash,
    imageHash,
    written,
    bytes,
  }
}

// Fixed-size worker pool over the file list. Parallelism lives here, at the photo
// level, which is why sharp.concurrency(1) is set below -- letting libvips also thread
// each individual resize would oversubscribe the machine and slow the whole run down.
async function pool(items, limit, worker) {
  const results = new Array(items.length)
  let next = 0

  const runners = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (true) {
      const i = next++
      if (i >= items.length) return
      results[i] = await worker(items[i], i)
    }
  })

  await Promise.all(runners)
  return results
}

// --- main -----------------------------------------------------------------------

let opts
try {
  opts = parseArgs(process.argv.slice(2))
} catch (error) {
  console.error(`${error.message}\n\nRun with no arguments for usage.`)
  process.exit(1)
}

const srcRoot = resolve(opts.dir)

// Accept either layout: a folder with an originals/ subfolder, or a folder that is
// itself the originals. Exports usually land as the latter.
let sourceDir = join(srcRoot, 'originals')
try {
  await stat(sourceDir)
} catch {
  sourceDir = srcRoot
}

const outDir = opts.out ? resolve(opts.out) : srcRoot
const year = opts.year ?? basename(srcRoot)

let entries
try {
  entries = (await readdir(sourceDir)).filter((f) => SOURCE_EXTS.has(extname(f).toLowerCase())).sort()
} catch {
  console.error(`cannot read ${sourceDir}`)
  process.exit(1)
}

if (entries.length === 0) {
  console.error(`no images in ${sourceDir}`)
  process.exit(1)
}

sharp.concurrency(1)
// The operation cache is dead weight for a batch of thousands of distinct files: every
// photo is a cache miss, and holding them costs memory for the length of the run.
sharp.cache(false)

console.log(`${entries.length} originals in ${sourceDir}`)
console.log(`writing to ${outDir}  (manifest year "${year}")`)
console.log(`widths  ${opts.widths.join(', ')}`)
console.log(`formats ${opts.formats.join(', ')}`)
console.log(`exif    ${opts.exif}${opts.exif === 'all' ? '  -- includes GPS, and these files are public' : ''}`)
console.log(`${opts.dryRun ? 'DRY RUN -- ' : ''}${opts.concurrency} at a time${opts.changed ? ', by content' : ''}\n`)

const started = Date.now()

// --changed needs the hashes the last run recorded. Without the flag nothing is read: the
// manifest is rebuilt from the originals either way.
const manifestPath = join(outDir, 'manifest.json')
const previousByName = new Map()
if (opts.changed) {
  try {
    for (const photo of JSON.parse(await readFile(manifestPath, 'utf8')).photos ?? []) previousByName.set(photo.name, photo)
  } catch (error) {
    if (error.code !== 'ENOENT') {
      console.error(`cannot read existing ${manifestPath}: ${error.message}`)
      process.exit(1)
    }
  }
}

// With --changed, an original that is gone takes its outputs with it: every file in a
// {width}px/ or poster/{width}px/ folder whose name matches no original. Found by listing the
// folders rather than from the manifest, so files a manifest never listed go too.
//
// Refused, before anything is written, when it would remove more than half the photos and
// more than ten: that is a missing or half-copied originals/ folder, not deletions. Delete by
// hand if it really is.
if (opts.changed) {
  const keep = new Set(entries.map((entry) => basename(entry, extname(entry))))
  const tierDirs = async (dir) => {
    try {
      return (await readdir(dir, { withFileTypes: true }))
        .filter((d) => d.isDirectory() && /^\d+px$/.test(d.name))
        .map((d) => join(dir, d.name))
    } catch {
      return []
    }
  }
  const orphans = []
  for (const dir of [...(await tierDirs(outDir)), ...(await tierDirs(join(outDir, 'poster')))]) {
    for (const file of await readdir(dir)) {
      const ext = extname(file)
      if ((ext === '.webp' || ext === '.avif') && !keep.has(basename(file, ext))) orphans.push(join(dir, file))
    }
  }

  const gone = [...new Set(orphans.map((path) => basename(path, extname(path))))].sort()
  const known = new Set([...keep, ...gone]).size
  if (gone.length > 10 && gone.length > known / 2) {
    console.error(`--changed would delete the outputs of ${gone.length} of ${known} photos, whose originals are not in`)
    console.error(`${sourceDir}. That looks like a missing originals folder, so nothing was changed.`)
    process.exit(1)
  }

  for (const name of gone) {
    const files = orphans.filter((path) => basename(path, extname(path)) === name).length
    console.log(`  ${opts.dryRun ? 'would delete' : 'delete'}  ${name}  ${files} files -- its original is gone`)
  }
  if (!opts.dryRun) await Promise.all(orphans.map((path) => rm(path)))
  if (gone.length) console.log('')
}

const failures = []
let done = 0

const results = await pool(entries, opts.concurrency, async (entry) => {
  try {
    const result = await processPhoto(opts, sourceDir, outDir, entry, previousByName.get(basename(entry, extname(entry))))
    done++
    if (result.written) {
      const kind = result.animated ? ' (animated)' : ''
      console.log(`  ${String(done).padStart(4)}/${entries.length}  ${result.name}${kind}  ${result.written} files`)
    } else if (result.metadataOnly) {
      console.log(`  ${String(done).padStart(4)}/${entries.length}  ${result.name}  metadata only, no files`)
    }
    return result
  } catch (error) {
    done++
    failures.push({ entry, message: error.message })
    console.error(`  FAIL  ${entry} -- ${error.message}`)
    return null
  }
})

const ok = results.filter(Boolean)
const totalWritten = ok.reduce((n, r) => n + r.written, 0)
const totalBytes = ok.reduce((n, r) => n + r.bytes, 0)

// The manifest is what lets the frontend do the things it currently cannot: set
// width/height on every <img> (no layout shift, and it retires the min-width:200px hack
// in AlbumContent that works around zero-size tiles never lazy-loading), build a srcset
// that only advertises tiers that were actually generated, know which items are clips,
// and caption a photo with the camera that took it.
if (!opts.dryRun) {
  const manifest = {
    year,
    formats: opts.formats,
    // AVIF is not emitted below this width (see AVIF_MIN_WIDTH), so a <picture> built
    // from `tiers` has to filter its AVIF <source> against this or it will advertise
    // files that were never written.
    avifMinWidth: opts.formats.includes('avif') ? AVIF_MIN_WIDTH : null,
    photos: ok
      .map(({ name, width, height, tiers, widths, animated, exif, keywords, sha256, imageHash }) => ({
        name,
        width,
        height,
        tiers,
        // Parallel to `tiers`: the real intrinsic width of each file, which is what a
        // srcset w descriptor must carry. Differs from the tier number for portraits.
        widths,
        ...(animated ? { animated: true } : {}),
        ...(exif ? { exif } : {}),
        ...(keywords.length ? { keywords } : {}),
        // The original's content, and the same less its keywords and export date (JPEG only),
        // which are what --changed compares. Every run records them.
        sha256,
        ...(imageHash ? { imageHash } : {}),
      }))
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)),
  }
  await mkdir(outDir, { recursive: true })
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + '\n')
  console.log(`\nmanifest.json  ${manifest.photos.length} photos`)
}

const metadataOnly = ok.filter((r) => r.metadataOnly).length
if (metadataOnly) {
  const next = opts.dryRun ? 'a real run would only rewrite the manifest' : 'upload the manifest; no files to sync'
  console.log(`${metadataOnly} photos had only their metadata change: ${next}`)
}
const elapsed = ((Date.now() - started) / 1000).toFixed(1)
console.log(`${totalWritten} files  ${(totalBytes / 1048576).toFixed(1)} MB  ${elapsed}s`)

if (failures.length) {
  console.error(`\n${failures.length} failed:`)
  for (const f of failures) console.error(`  ${f.entry} -- ${f.message}`)
  process.exit(1)
}
