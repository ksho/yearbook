#!/usr/bin/env node
//
// Builds the video ladder for one album year's clips.
//
//   node scripts/derive-clips.mjs ~/Pictures/yearbook/2025/video
//
// Reads   <src>/*.{mov,mp4,m4v,gif,webp}   (or <src>/video/*, if <src> is the year folder)
// Writes  <out>/full/800px/NAME.mp4  <out>/full/1200px/NAME.mp4
//             the whole clip, with its sound, for the lightbox; also what the album lists
//         <out>/loop/12s/400px/NAME.mp4  (and 800px, 1200px)
//             the grid's loop: 12 s from the middle of the clip, silent
//         <out>/loop/12s/poster/200px/NAME.webp  (and 400, 800, 1200)
//             the loop's first frame
//         ... and the same under loop/8s, loop/20s and loop/24s (--loops)
//         <out>/manifest.json            PRIVATE -- upload it without an ACL
//
// Every loop length is written so the site can switch between them with a setting,
// CLIP_LOOP_SECONDS, and no re-encode or re-upload.
//
// The companion to derive-sizes.mjs, kept apart from it because this one is ffmpeg-driven
// and that one is sharp-driven. Same conventions: tiers bound the longest edge, nothing is
// upscaled, outputs newer than their source are skipped, --force rebuilds, --dry-run writes
// nothing. The manifest is merged rather than rewritten, so a one-clip re-run keeps the rest.
// --changed goes by each source's bytes instead of its date, and deletes the outputs of a
// source that is gone, as derive-sizes.mjs's does; see CHANGED there.
//
// Subfolders of the source are not read, which is what keeps the already-served clips in
// video/webp/ out of a normal run. Pass that folder itself to encode from it, for a clip
// whose original is gone; the outputs then go to its parent, video/.

import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { createRequire } from 'node:module'
import { mkdir, mkdtemp, open, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { setPriority, tmpdir } from 'node:os'
import { basename, dirname, extname, join, resolve } from 'node:path'

const require = createRequire(import.meta.url)
const sharp = require('sharp')

// Longest-edge tiers for a loop, as with the photos. 400 is always written: a source smaller
// than 400 is encoded at its own size into 400px/, and the manifest records its true width.
// 1200 matches ANIMATED_MAX_WIDTH in derive-sizes.mjs; a phone's portrait tile needs it.
const TIERS = [400, 800, 1200]
const ANCHOR_TIER = 400

// The lightbox plays the whole clip from these, with sound. No 400: that is a grid tile's
// size, and the lightbox fills the screen. 800 is what a phone plays for a landscape clip and
// is always written, at the source's own size if that is smaller -- which makes full/800px/
// the one folder every clip has whichever loop is served, so it is what the album lists.
const FULL_TIERS = [800, 1200]
const FULL_ANCHOR = 800

// Loop lengths, in seconds, each cut from the middle of the clip: a 20 s clip's 8 s loop is
// seconds 6-14. The site serves 12 unless CLIP_LOOP_SECONDS says otherwise (chosen with Karl
// in December 2026 after comparing all four on 2022 and 2025); the rest stay encoded and
// uploaded so that can change without touching the files.
const LOOPS = [8, 12, 20, 24]

// Posters are what a clip tile shows until its video is near the viewport, so they are sized
// like photos. 200 is the lightbox thumbnail strip, and like 400 for the video it is always
// written.
const POSTER_TIERS = [200, 400, 800, 1200]
const POSTER_ANCHOR = 200
// derive-sizes.mjs's WebP settings, so a poster looks like the photo next to it.
const POSTER_WEBP = { quality: 80, effort: 6, smartSubsample: true }
// The poster is the loop's first frame, so the tile does not jump when the video takes over.
// A loop that starts at 0 is the exception: frame 0 is often black, or mid-blur from the phone
// coming up, so its poster is half a second in.
const POSTER_AT_SECONDS = 0.5

// Settled in December 2026 with Karl: H.264 only (AV1 measured ~3% smaller and Safari
// decodes it only on the newest hardware), at 24 fps, CRF 28 (measured against 26 and 30 on
// real 2025 sources; 30 visibly broke up the busiest clip). Audio is kept in the full-length
// files and dropped from the grid's loop, which always plays muted.
//
const DEFAULTS = { crf: 28, fps: 24, preset: 'slow', audioBitrate: '96k' }

const SOURCE_EXTS = new Set(['.mov', '.mp4', '.m4v', '.gif', '.webp'])

// Sorting, the month rail and the lightbox caption all parse this prefix (keyDate() in
// lib/photos.ts). A clip without it would sort to the end of the year with no caption.
const DATE_PREFIX = /^\d{8}/

// The old ffmpeg recipe named its output '<source>_50.webp' (the libwebp quality). Dropping
// that suffix gives back the original's own basename, so a clip re-encoded from its served
// WebP and the same clip later re-encoded from its .mov land on one manifest entry.
const QUALITY_SUFFIX = /_\d{2}$/

// iPhones have recorded HLG (and Dolby Vision, whose base layer is HLG) since the iPhone 12.
// Squeezed into 8-bit SDR without tonemapping it comes out flat and grey.
const HDR_TRANSFERS = new Set(['arib-std-b67', 'smpte2084'])
const TONEMAP =
  'zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv'

function parseArgs(argv) {
  const opts = {
    dir: null,
    out: null,
    year: null,
    force: false,
    changed: false,
    dryRun: false,
    // VideoToolbox is Apple's, so everywhere else decodes on the CPU.
    hwaccel: process.platform === 'darwin',
    only: null,
    // Measured on an M4 Max, five 2026 clips (4K HDR, 3 min in all): one at a time 93 s,
    // two 82 s, three 80 s. One clip already keeps ~11 of the 16 cores busy, so a third
    // buys almost nothing; the second mostly fills the gaps while one clip makes posters.
    concurrency: 2,
    crf: DEFAULTS.crf,
    fps: DEFAULTS.fps,
    loops: LOOPS,
    preset: DEFAULTS.preset,
    tiers: TIERS,
  }

  const number = (flag, value) => {
    const n = Number(value)
    if (!Number.isFinite(n) || n <= 0) throw new Error(`${flag} must be a positive number`)
    return n
  }

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--force') opts.force = true
    else if (arg === '--changed') opts.changed = true
    else if (arg === '--dry-run') opts.dryRun = true
    else if (arg === '--no-hwaccel') opts.hwaccel = false
    else if (arg === '--out') opts.out = argv[++i]
    else if (arg === '--year') opts.year = argv[++i]
    else if (arg === '--only') opts.only = argv[++i].split(',').map((s) => s.trim()).filter(Boolean)
    else if (arg === '--concurrency') opts.concurrency = number(arg, argv[++i])
    else if (arg === '--crf') opts.crf = number(arg, argv[++i])
    else if (arg === '--fps') opts.fps = number(arg, argv[++i])
    else if (arg === '--loops') opts.loops = argv[++i].split(',').map((t) => number(arg, t.trim()))
    else if (arg === '--preset') opts.preset = argv[++i]
    else if (arg === '--tiers') opts.tiers = argv[++i].split(',').map((t) => number(arg, t.trim()))
    else if (arg.startsWith('-')) throw new Error(`unknown flag: ${arg}`)
    else if (!opts.dir) opts.dir = arg
    else throw new Error(`unexpected argument: ${arg}`)
  }

  if (!opts.dir) {
    console.error('usage: node scripts/derive-clips.mjs <src-dir> [options]')
    console.error('')
    console.error('  <src-dir>            folder of clip originals, or a year folder containing video/')
    console.error('  --out <dir>          where to write (default: the source folder; its parent for video/webp)')
    console.error('  --year <name>        manifest label (default: worked out from the path)')
    console.error('  --only a,b           only sources whose name starts with one of these')
    console.error(`  --crf N              x264 quality, lower is better and bigger (default ${DEFAULTS.crf})`)
    console.error(`  --fps N              output frame rate, never above the source's (default ${DEFAULTS.fps})`)
    console.error(`  --loops 8,12         loop lengths in seconds, each from the middle of the clip (default ${LOOPS.join(',')})`)
    console.error(`  --preset P           x264 preset (default ${DEFAULTS.preset})`)
    console.error(`  --tiers 400,800      override the loop's ladder; ${ANCHOR_TIER} is always written`)
    console.error('  --concurrency N      clips in flight at once (default 2; 3 gains almost nothing more)')
    console.error('  --no-hwaccel         decode on the CPU instead of on a Mac media engine (for comparing)')
    console.error('  --changed            go by content, not dates: skip sources whose bytes are unchanged,')
    console.error('                         and delete the outputs of sources that are gone')
    console.error('  --force              rebuild outputs that already exist')
    console.error('  --dry-run            report what would be written or deleted, change nothing')
    process.exit(1)
  }

  if (opts.force && opts.changed) throw new Error('--force and --changed do not mix: --force rebuilds everything')

  if (!opts.tiers.includes(ANCHOR_TIER)) opts.tiers.push(ANCHOR_TIER)
  opts.tiers = [...new Set(opts.tiers)].sort((a, b) => a - b)
  opts.loops = [...new Set(opts.loops)].sort((a, b) => a - b)
  if (!Number.isInteger(opts.concurrency)) throw new Error('--concurrency must be a whole number')
  return opts
}

// --- helpers ----------------------------------------------------------------------

function run(cmd, args, { input } = {}) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(cmd, args, { stdio: [input ? 'pipe' : 'ignore', 'pipe', 'pipe'] })
    const out = []
    let err = ''
    child.stdout.on('data', (chunk) => out.push(chunk))
    child.stderr.on('data', (chunk) => {
      // Only the tail is worth reporting, and an ffmpeg encode can be chatty.
      err = (err + chunk).slice(-4000)
    })
    child.on('error', (error) =>
      reject(error.code === 'ENOENT' ? new Error(`${cmd} not found -- install ffmpeg (on a Mac, brew install ffmpeg)`) : error)
    )
    child.on('close', (code) => {
      if (code === 0) resolvePromise(Buffer.concat(out))
      else reject(new Error(`${cmd} exited ${code}: ${err.trim().split('\n').slice(-3).join(' | ')}`))
    })
    if (input) child.stdin.end(input)
  })
}

// Bounds the longest edge at `tier` without enlarging. `even` is for the video, whose 4:2:0
// chroma needs both dimensions divisible by two -- the served 1000x563 clip would not encode
// at all until it was cropped. The aspect drift from rounding is under a pixel.
function fitLongest(width, height, tier, even) {
  const scale = Math.min(1, tier / Math.max(width, height))
  const round = (n) => (even ? Math.max(2, Math.round(n / 2) * 2) : Math.max(1, Math.round(n)))
  return { width: round(width * scale), height: round(height * scale) }
}

// The tiers a source of this size gets. Skip rather than clamp, as derive-sizes.mjs does:
// an 800px folder holding a 600px file is a second copy of the 400 tier that the player
// would pick for no gain. The anchor is the exception, written whatever the source size.
function tiersFor(longest, ladder, anchor) {
  return ladder.filter((tier) => tier === anchor || tier <= longest)
}

async function sniff(path) {
  const handle = await open(path, 'r')
  try {
    const { buffer } = await handle.read(Buffer.alloc(12), 0, 12, 0)
    if (buffer.toString('latin1', 0, 4) === 'GIF8') return 'gif'
    if (buffer.toString('latin1', 0, 4) === 'RIFF' && buffer.toString('latin1', 8, 12) === 'WEBP') return 'webp'
    return 'video'
  } finally {
    await handle.close()
  }
}

async function isFresh(path, sourceMtimeMs) {
  try {
    return (await stat(path)).mtimeMs >= sourceMtimeMs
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

// Streamed: a 4K original runs to gigabytes. About 2 GB/s here, so a year of clips adds
// ten seconds or so to a run.
function hashFile(path) {
  return new Promise((resolvePromise, reject) => {
    const hash = createHash('sha256')
    createReadStream(path)
      .on('data', (chunk) => hash.update(chunk))
      .on('error', reject)
      .on('end', () => resolvePromise(hash.digest('hex')))
  })
}

const mb = (bytes) => `${(bytes / 1048576).toFixed(2)} MB`

// --- probing ----------------------------------------------------------------------

// Everything the encode and the manifest need, from one ffprobe. `input` is the argument
// list that opens the source for ffmpeg, which for an animated WebP is a frame list rather
// than the file itself.
async function probeVideo(path, kind) {
  const json = JSON.parse(
    (
      await run('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', path])
    ).toString()
  )

  const streams = json.streams ?? []
  const video = streams.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic)
  if (!video) throw new Error('no video stream')

  // iPhones can carry a second, spatial-audio track ffmpeg cannot decode. The first
  // decodable one is the plain stereo mix.
  const audio = streams.find((s) => s.codec_type === 'audio' && s.codec_name && s.codec_name !== 'apac')

  // ffmpeg applies the display matrix by default (autorotate), so the frames it hands the
  // filters are already upright. What is recorded, and what the tiers are fitted to, is the
  // size after that rotation.
  const rotation =
    Number(video.side_data_list?.find((d) => d.rotation !== undefined)?.rotation ?? video.tags?.rotate ?? 0) % 360
  const quarterTurn = Math.abs(rotation) === 90 || Math.abs(rotation) === 270

  const rate = (r) => {
    const [n, d] = String(r ?? '').split('/').map(Number)
    return n && d ? n / d : NaN
  }
  // avg_frame_rate is the honest one for phone footage, which is variable-rate. A GIF's can
  // come back as nonsense like 100/1, which the min() against --fps absorbs.
  const sourceFps = rate(video.avg_frame_rate) || rate(video.r_frame_rate) || DEFAULTS.fps

  return {
    kind,
    input: kind === 'gif' ? ['-f', 'gif', '-i', path] : ['-i', path],
    stream: `0:${video.index}`,
    width: quarterTurn ? video.height : video.width,
    height: quarterTurn ? video.width : video.height,
    // The video track's own length, not the container's. An iPhone trim can leave the
    // spatial-audio track starting 1.5 s before the picture, and the container counts it:
    // 24.4 s for 22.9 s of video, which put the middle of the clip 0.7 s late.
    duration: Number(video.duration ?? json.format?.duration ?? 0),
    sourceFps,
    hdr: HDR_TRANSFERS.has(video.color_transfer),
    audio: audio ? `0:${audio.index}` : null,
  }
}

// ffmpeg 6.1 cannot decode animated WebP ("image data not found"), so sharp pulls the frames
// out and ffmpeg reads them back through the concat demuxer, which carries each frame's own
// delay -- the old clips are 12 fps but nothing guarantees every frame is 1/12 s. Quality is
// capped by the WebP; this path is only for a clip whose original is gone.
async function probeWebp(path, workDir) {
  const meta = await sharp(path).metadata()
  const pages = meta.pages ?? 1
  if (pages < 2) throw new Error('a still WebP, not a clip')

  const { data, info } = await sharp(path, { animated: true, limitInputPixels: false })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true })

  const width = info.width
  const frameHeight = info.pageHeight ?? info.height / pages
  const frameBytes = width * frameHeight * 4
  // A missing or zero delay is how some encoders spell "default", which browsers play at
  // 100 ms.
  const delays = Array.from({ length: pages }, (_, i) => meta.delay?.[i] || 100)

  const lines = ['ffconcat version 1.0']
  let last = null
  for (let i = 0; i < pages; i++) {
    const frame = join(workDir, `f${String(i).padStart(5, '0')}.png`)
    await sharp(data.subarray(i * frameBytes, (i + 1) * frameBytes), {
      raw: { width, height: frameHeight, channels: 4 },
    })
      .png({ compressionLevel: 0 })
      .toFile(frame)
    const seconds = delays[i] / 1000
    lines.push(`file '${frame}'`, `duration ${seconds.toFixed(4)}`)
    last = frame
  }
  // The concat demuxer ignores the duration of the final entry unless the file is repeated.
  lines.push(`file '${last}'`)

  const list = join(workDir, 'frames.ffconcat')
  await writeFile(list, lines.join('\n') + '\n')

  const totalSeconds = delays.reduce((sum, ms) => sum + ms, 0) / 1000
  return {
    kind: 'webp',
    input: ['-f', 'concat', '-safe', '0', '-i', list],
    stream: '0:v:0',
    width,
    height: frameHeight,
    duration: totalSeconds,
    sourceFps: pages / totalSeconds,
    hdr: false,
    audio: null,
  }
}

// --- encoding ---------------------------------------------------------------------

// Shared front of the filter chain: drop to the output frame rate first, so nothing after it
// works on frames that are thrown away, then resize and, for HDR, tonemap at the top size
// rather than at 4K.
//
// The colour handling is explicit because two of the inputs are RGB (GIF, the WebP frames)
// and swscale would otherwise convert those with the BT.601 matrix, which a browser reading
// an HD stream assumes is BT.709: a visible hue shift. Every output is BT.709, tagged so.
//
// The tags are stamped on the frames with setparams, not only passed as encoder options:
// ffmpeg 8 takes them from the frames, and a GIF's frames carry none, so -color_trc alone
// came out as 'unknown' on every SDR output.
const BT709 = 'setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv'

function frontChain(source, size, fps) {
  const scale = `scale=w=${size.width}:h=${size.height}:flags=lanczos`
  if (source.hdr) return `fps=${fps},${scale},${TONEMAP},format=yuv420p,${BT709}`
  return `fps=${fps},${scale}:out_color_matrix=bt709:out_range=tv,format=yuv420p,${BT709}`
}

const X264 = (opts) => [
  '-c:v', 'libx264',
  '-preset', opts.preset,
  '-crf', String(opts.crf),
  '-profile:v', 'high',
  '-pix_fmt', 'yuv420p',
  '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv',
  // Safari wants the avc1 tag in an MP4; it is ffmpeg's default for libx264, stated anyway.
  '-tag:v', 'avc1',
  // Required. Without it the moov atom sits at the end of the file and playback cannot start
  // until the whole file has arrived.
  '-movflags', '+faststart',
]

// Input options that open the source. A phone's 4K HEVC is decoded on the media engine
// rather than the CPU, which was most of the work; ffmpeg falls back to software decoding by
// itself for anything the engine refuses. The frames come back to system memory in the same
// 10-bit format the software decoder produces, so the filter chain after it is unchanged.
const hwaccel = (source, opts) => (opts.hwaccel && source.kind === 'video' ? ['-hwaccel', 'videotoolbox'] : [])

// One ffmpeg run writes every stale set of a clip -- the full clip and each loop, every tier
// of each. The source is decoded, resized and tonemapped once, then split: the loops are
// nested windows around the middle, so the widest one (or the whole clip, when the full set
// is stale too) holds them all, and each set trims its own span out of it. Before, each set
// was its own run, which decoded the middle of a 4K original five times over.
//
// Each output goes to a .part file renamed on success, so an interrupted run never leaves a
// truncated MP4 that looks fresh to the next one.
//
// `sets` are { plan, start, duration, audio }; a null duration means to the end of the clip.
async function encodeSets(source, sets, fps, opts) {
  const whole = sets.some((s) => s.duration === null)
  const winStart = whole ? 0 : Math.min(...sets.map((s) => s.start))
  const winEnd = whole ? null : Math.max(...sets.map((s) => s.start + s.duration))

  // The front chain runs once, at the largest size any output needs; every other tier is
  // scaled down from it, as the smaller tiers of a set always were.
  const outputs = sets.flatMap((set) => set.plan)
  const top = outputs.reduce((a, b) => (b.size.width * b.size.height > a.size.width * a.size.height ? b : a))
  const sameSize = (a, b) => a.width === b.width && a.height === b.height

  const graph = [`[${source.stream}]${frontChain(source, top.size, fps)},split=${sets.length}${sets.map((_, s) => `[s${s}]`).join('')}`]
  const labels = []
  for (const [s, set] of sets.entries()) {
    // Trimmed by frame number, not by time: after fps= the frames sit on an exact grid from
    // the window's start, and loop starts are already rounded to that grid, so a time-based
    // trim could only gain or lose a frame to rounding.
    const offset = Math.round((set.start - winStart) * fps)
    const covers = set.duration === null || (offset === 0 && winEnd !== null && set.start + set.duration >= winEnd)
    const trim = covers ? 'null' : `trim=start_frame=${offset}:end_frame=${offset + Math.ceil(set.duration * fps - 1e-6)},setpts=PTS-STARTPTS`
    graph.push(`[s${s}]${trim},split=${set.plan.length}${set.plan.map((_, t) => `[s${s}t${t}]`).join('')}`)
    for (const [t, tier] of set.plan.entries()) {
      const label = `o${s}t${t}`
      graph.push(
        sameSize(tier.size, top.size)
          ? `[s${s}t${t}]null[${label}]`
          : `[s${s}t${t}]scale=w=${tier.size.width}:h=${tier.size.height}:flags=lanczos[${label}]`
      )
      labels.push({ label, tier, audio: set.audio })
    }
  }

  const args = [
    '-v', 'error', '-y',
    // As input options: ffmpeg seeks to the keyframe before the window and decodes forward,
    // discarding up to it, so the cut is frame-accurate; and decoding stops at the end of
    // the window rather than reading the rest of the source.
    ...hwaccel(source, opts),
    ...(winStart > 0 ? ['-ss', winStart.toFixed(3)] : []),
    ...(winEnd !== null ? ['-t', (winEnd - winStart).toFixed(3)] : []),
    ...source.input,
    '-filter_complex', graph.join(';'),
  ]

  for (const { label, tier, audio } of labels) {
    args.push('-map', `[${label}]`)
    if (audio && source.audio) args.push('-map', source.audio, '-c:a', 'aac', '-b:a', DEFAULTS.audioBitrate, '-ac', '2')
    else args.push('-an')
    // No metadata, no chapters, no data tracks. iPhone .mov files carry the location as
    // QuickTime metadata, and these files are public.
    args.push('-map_metadata', '-1', '-map_chapters', '-1', '-sn', '-dn')
    args.push(...X264(opts), '-f', 'mp4', `${tier.path}.part`)
  }

  await Promise.all(outputs.map((tier) => mkdir(dirname(tier.path), { recursive: true })))
  await run('ffmpeg', args)

  let bytes = 0
  for (const tier of outputs) {
    await rename(`${tier.path}.part`, tier.path)
    bytes += (await stat(tier.path)).size
  }
  return bytes
}

async function encodePosters(source, posters, start, opts) {
  const at = start > 0 ? start : Math.min(POSTER_AT_SECONDS, source.duration / 2 || 0)
  const top = posters[posters.length - 1]

  // A poster need not have even dimensions (1280x720 fits to 1200x675), and zscale refuses
  // 4:2:0 at an odd size, so the HDR chain moves to 4:4:4 before tonemapping. It comes back
  // through YUV on its way to RGB because zscale leaves the frame tagged as limited-range
  // planar RGB, which the PNG encoder refuses outright.
  const chain = source.hdr
    ? `scale=w=${top.size.width}:h=${top.size.height}:flags=lanczos,format=yuv444p10le,${TONEMAP},format=yuv444p,format=rgb24`
    : `scale=w=${top.size.width}:h=${top.size.height}:flags=lanczos,format=rgb24`

  const png = await run('ffmpeg', [
    '-v', 'error',
    ...hwaccel(source, opts),
    '-ss', at.toFixed(3),
    ...source.input,
    '-map', source.stream,
    '-frames:v', '1',
    '-vf', chain,
    '-f', 'image2pipe', '-c:v', 'png', '-',
  ])
  if (!png.length) throw new Error('no poster frame')

  let bytes = 0
  for (const poster of posters) {
    await mkdir(dirname(poster.path), { recursive: true })
    const info = await sharp(png)
      .resize(poster.size.width, poster.size.height, { fit: 'fill' })
      .webp(POSTER_WEBP)
      .toFile(poster.path)
    bytes += info.size
  }
  return bytes
}

// --- one clip ---------------------------------------------------------------------

async function processClip(opts, sourceDir, outDir, entry, previous) {
  const sourcePath = join(sourceDir, entry.file)
  const sourceStat = await stat(sourcePath)
  const kind = await sniff(sourcePath)
  // Recorded on every run; compared only with --changed. See CHANGED in derive-sizes.mjs.
  const hash = await hashFile(sourcePath)
  const sameBytes = opts.changed && previous?.sha256 === hash
  const isCurrent = (path) => {
    if (sameBytes) return exists(path)
    if (opts.changed && previous?.sha256) return false
    return isFresh(path, sourceStat.mtimeMs)
  }

  const workDir = kind === 'webp' ? await mkdtemp(join(tmpdir(), 'derive-clips-')) : null
  try {
    const source = kind === 'webp' ? await probeWebp(sourcePath, workDir) : await probeVideo(sourcePath, kind)

    const longest = Math.max(source.width, source.height)
    const fps = Math.min(opts.fps, Math.round(source.sourceFps) || opts.fps)
    const fullDuration = source.duration || Math.max(...opts.loops)

    const ladder = (tiers, anchor, folder) =>
      tiersFor(longest, tiers, anchor).map((tier) => ({
        tier,
        size: fitLongest(source.width, source.height, tier, true),
        path: join(outDir, ...folder, `${tier}px`, `${entry.name}.mp4`),
        label: [...folder, tier].join(' '),
      }))
    const posterLadder = (folder) =>
      tiersFor(longest, POSTER_TIERS, POSTER_ANCHOR).map((tier) => ({
        tier,
        size: fitLongest(source.width, source.height, tier, false),
        path: join(outDir, ...folder, 'poster', `${tier}px`, `${entry.name}.webp`),
      }))

    const allFresh = async (paths) => !opts.force && (await Promise.all(paths.map(isCurrent))).every(Boolean)

    // The whole clip. It depends only on the source.
    const full = ladder(FULL_TIERS, FULL_ANCHOR, ['full'])
    const fullStale = !(await allFresh(full.map((o) => o.path)))

    // Each loop is the middle of the clip, rounded to the frame so a re-run computes the same
    // start. A loop is stale when any of its files is older than the source, or when its cut
    // has moved, which a change to how the middle is found would do without touching a file.
    const loops = []
    for (const seconds of opts.loops) {
      const folder = ['loop', `${seconds}s`]
      const duration = Math.min(seconds, fullDuration)
      const start = Math.round(((fullDuration - duration) / 2) * fps) / fps
      const tiers = ladder(opts.tiers, ANCHOR_TIER, folder)
      const posters = posterLadder(folder)
      const meta = {
        start: Number(start.toFixed(3)),
        duration: Number(duration.toFixed(2)),
        tiers: tiers.map((p) => p.tier),
        widths: tiers.map((p) => p.size.width),
        posterTiers: posters.map((p) => p.tier),
        posterWidths: posters.map((p) => p.size.width),
      }
      const was = previous?.loops?.[seconds]
      const moved = !was || was.start !== meta.start || was.duration !== meta.duration
      const stale = moved || !(await allFresh([...tiers, ...posters].map((o) => o.path)))
      loops.push({ seconds, start, duration, tiers, posters, meta, stale })
    }

    // A loop length on record but not asked for this run keeps its entry while its files are
    // still current. After a re-edit, `--loops 12` would otherwise leave the other lengths
    // listed with outdated files; those are dropped, and the next full run brings them back.
    const kept = {}
    for (const [seconds, meta] of Object.entries(previous?.loops ?? {})) {
      if (opts.loops.includes(Number(seconds))) continue
      const folder = ['loop', `${seconds}s`]
      const paths = [
        ...meta.tiers.map((t) => join(outDir, ...folder, `${t}px`, `${entry.name}.mp4`)),
        ...meta.posterTiers.map((t) => join(outDir, ...folder, 'poster', `${t}px`, `${entry.name}.webp`)),
      ]
      if (await allFresh(paths)) kept[seconds] = meta
      else console.warn(`  note  ${entry.name}: dropping its ${seconds}s loop, which is older than the source`)
    }

    // Display size is the source's, after rotation; each file's own width is in `widths`.
    // `audio` says whether the full copy has sound -- a loop never does.
    const record = {
      name: entry.name,
      width: source.width,
      height: source.height,
      fps,
      audio: Boolean(source.audio),
      full: {
        duration: Number(fullDuration.toFixed(2)),
        tiers: full.map((p) => p.tier),
        widths: full.map((p) => p.size.width),
      },
      loops: Object.fromEntries(
        [...Object.entries(kept), ...loops.map((l) => [String(l.seconds), l.meta])].sort((x, y) => x[0] - y[0])
      ),
      sha256: hash,
    }

    const stale = loops.filter((l) => l.stale)
    const written = stale.reduce((n, l) => n + l.tiers.length + l.posters.length, 0) + (fullStale ? full.length : 0)
    if (!written || opts.dryRun) {
      return { record, kind, source, skipped: !written, written, bytes: 0, posterBytes: 0, tierBytes: [] }
    }

    const started = Date.now()
    let bytes = 0
    let posterBytes = 0
    const sets = stale.map((l) => ({ plan: l.tiers, start: l.start, duration: l.duration, audio: false }))
    if (fullStale) sets.push({ plan: full, start: 0, duration: null, audio: true })
    bytes += await encodeSets(source, sets, fps, opts)
    for (const l of stale) posterBytes += await encodePosters(source, l.posters, l.start, opts)

    const tierBytes = await Promise.all(
      [...stale.flatMap((l) => l.tiers), ...(fullStale ? full : [])].map(async (p) => [p.label, (await stat(p.path)).size])
    )

    return {
      record,
      kind,
      source,
      skipped: false,
      written,
      bytes: bytes + posterBytes,
      posterBytes,
      tierBytes,
      seconds: (Date.now() - started) / 1000,
    }
  } finally {
    if (workDir) await rm(workDir, { recursive: true, force: true })
  }
}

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

// --- main -------------------------------------------------------------------------

let opts
try {
  opts = parseArgs(process.argv.slice(2))
} catch (error) {
  console.error(`${error.message}\n\nRun with no arguments for usage.`)
  process.exit(1)
}

const srcRoot = resolve(opts.dir)

// Accept the year folder as well as its video/ folder, the way derive-sizes.mjs accepts a
// folder holding originals/.
let sourceDir = srcRoot
try {
  if ((await stat(join(srcRoot, 'video'))).isDirectory()) sourceDir = join(srcRoot, 'video')
} catch {
  // no video/ subfolder: the argument is the clip folder itself
}

// Encoding from the served WebPs writes beside them in video/, not inside video/webp/.
const fromServedWebp = basename(sourceDir) === 'webp' && basename(dirname(sourceDir)) === 'video'
const outDir = opts.out ? resolve(opts.out) : fromServedWebp ? dirname(sourceDir) : sourceDir

// <year>/video -> <year>; <year>/video/webp -> <year>.
const yearDir = fromServedWebp ? dirname(dirname(sourceDir)) : basename(sourceDir) === 'video' ? dirname(sourceDir) : sourceDir
const year = opts.year ?? basename(yearDir)

let files
try {
  files = (await readdir(sourceDir, { withFileTypes: true }))
    .filter((d) => d.isFile() && SOURCE_EXTS.has(extname(d.name).toLowerCase()))
    .map((d) => d.name)
    .sort()
} catch {
  console.error(`cannot read ${sourceDir}`)
  process.exit(1)
}

// Video originals win over a GIF or WebP of the same clip: they are the better source.
const SOURCE_RANK = { '.mov': 3, '.mp4': 3, '.m4v': 3, '.gif': 1, '.webp': 1 }
const byName = new Map()
const skippedUndated = []
for (const file of files) {
  const name = basename(file, extname(file)).replace(QUALITY_SUFFIX, '')
  if (!DATE_PREFIX.test(name)) {
    skippedUndated.push(file)
    continue
  }
  if (opts.only && !opts.only.some((prefix) => name.startsWith(prefix) || file.startsWith(prefix))) continue

  const existing = byName.get(name)
  if (existing) {
    const keep = SOURCE_RANK[extname(file).toLowerCase()] > SOURCE_RANK[extname(existing.file).toLowerCase()] ? file : existing.file
    console.warn(`  note  ${existing.file} and ${file} are the same clip; using ${keep}`)
    byName.set(name, { name, file: keep })
  } else {
    byName.set(name, { name, file })
  }
}
const entries = [...byName.values()]

for (const file of skippedUndated) {
  console.warn(`  skip  ${file} -- name must start YYYYMMDD; the album sorts and captions by it`)
}

if (entries.length === 0) {
  console.error(`no clips to process in ${sourceDir}`)
  process.exit(1)
}

sharp.cache(false)

// A year takes most of an hour with every core busy. Run below everything else so the laptop
// stays usable meanwhile: it costs nothing when the machine is otherwise idle, and every ffmpeg
// started from here inherits it. Without this, three clips at once starved other apps.
try {
  setPriority(10)
} catch {
  // not permitted here; run at normal priority
}

console.log(`${entries.length} clips in ${sourceDir}`)
console.log(`writing to ${outDir}  (manifest year "${year}")`)
console.log(`loops   ${opts.loops.join(', ')} s from the middle, silent; tiers ${opts.tiers.join(', ')} under loop/{N}s/, posters ${POSTER_TIERS.join(', ')}`)
console.log(`encode  H.264 crf ${opts.crf} preset ${opts.preset}, ${opts.fps} fps`)
console.log(`full    whole clip, AAC ${DEFAULTS.audioBitrate}; tiers ${FULL_TIERS.join(', ')} under full/`)
console.log(`${opts.dryRun ? 'DRY RUN -- ' : ''}${opts.concurrency} at a time\n`)

// Read up front as well as merged into at the end: it records where each clip's loop was
// cut, which is how a moved cut is noticed without --force.
const manifestPath = join(outDir, 'manifest.json')
let previous = []
try {
  previous = JSON.parse(await readFile(manifestPath, 'utf8')).clips ?? []
} catch (error) {
  if (error.code !== 'ENOENT') {
    console.error(`cannot read existing ${manifestPath}: ${error.message}`)
    process.exit(1)
  }
}
const previousByName = new Map(previous.map((clip) => [clip.name, clip]))

// Merged, never rewritten: entries for clips not in this run are kept, so a re-run on one
// re-edited clip (or with --only) does not drop the rest of the year.
//
// Written after every clip rather than once at the end. A loop with no manifest entry
// counts as moved and is re-encoded however fresh its files are, so with an end-of-run
// write a run stopped partway redid every finished clip's loops. Now it loses at most the
// clips in flight. The write goes through a temporary file and a rename, so a stop mid-write
// cannot leave half a manifest, and the writes are chained so two clips finishing together
// cannot interleave.
//
// Its own file rather than a key in the photo manifest because derive-sizes.mjs rewrites
// that one wholesale, and the two scripts have to be able to re-run independently.
const merged = new Map(previousByName)
let manifestWrites = Promise.resolve()
function saveManifest() {
  const manifest = {
    year,
    clips: [...merged.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)),
  }
  manifestWrites = manifestWrites.then(async () => {
    await mkdir(outDir, { recursive: true })
    await writeFile(`${manifestPath}.part`, JSON.stringify(manifest, null, 2) + '\n')
    await rename(`${manifestPath}.part`, manifestPath)
  })
  return manifestWrites
}

// With --changed, a source that is gone takes its outputs and its manifest entry with it,
// as in derive-sizes.mjs: every file under full/, loop/{N}s/ and its posters whose name
// matches no source here. Not with --only, where most sources are left out on purpose. The
// same guard against a missing folder: more than half the clips, and more than ten, refuses.
if (opts.changed && opts.only) {
  console.log('  note  --only: nothing is deleted, since most sources are left out of this run\n')
} else if (opts.changed) {
  const keep = new Set(entries.map((entry) => entry.name))
  const subdirs = async (dir, pattern) => {
    try {
      return (await readdir(dir, { withFileTypes: true }))
        .filter((d) => d.isDirectory() && pattern.test(d.name))
        .map((d) => join(dir, d.name))
    } catch {
      return []
    }
  }
  const tierDirs = (dir) => subdirs(dir, /^\d+px$/)
  const loopDirs = await subdirs(join(outDir, 'loop'), /^\d+s$/)
  const folders = [
    ...(await tierDirs(join(outDir, 'full'))).map((dir) => [dir, '.mp4']),
    ...(await Promise.all(loopDirs.map(tierDirs))).flat().map((dir) => [dir, '.mp4']),
    ...(await Promise.all(loopDirs.map((dir) => tierDirs(join(dir, 'poster'))))).flat().map((dir) => [dir, '.webp']),
  ]
  const orphans = []
  for (const [dir, ext] of folders) {
    for (const file of await readdir(dir)) {
      if (extname(file) === ext && !keep.has(basename(file, ext))) orphans.push(join(dir, file))
    }
  }

  const gone = [
    ...new Set([...orphans.map((path) => basename(path, extname(path))), ...[...merged.keys()].filter((n) => !keep.has(n))]),
  ].sort()
  const known = new Set([...keep, ...gone]).size
  if (gone.length > 10 && gone.length > known / 2) {
    console.error(`--changed would delete ${gone.length} of ${known} clips, whose sources are not in ${sourceDir}.`)
    console.error('That looks like a missing or wrong folder, so nothing was changed.')
    process.exit(1)
  }

  for (const name of gone) {
    const files = orphans.filter((path) => basename(path, extname(path)) === name).length
    console.log(`  ${opts.dryRun ? 'would delete' : 'delete'}  ${name}  ${files} files -- its source is gone`)
  }
  if (!opts.dryRun && gone.length) {
    await Promise.all(orphans.map((path) => rm(path)))
    for (const name of gone) merged.delete(name)
    await saveManifest()
  }
  if (gone.length) console.log('')
}

const started = Date.now()
const failures = []
let done = 0

const results = await pool(entries, opts.concurrency, async (entry) => {
  try {
    const result = await processClip(opts, sourceDir, outDir, entry, previousByName.get(entry.name))
    if (!opts.dryRun && !result.skipped) {
      merged.set(result.record.name, result.record)
      await saveManifest()
    }
    done++
    const { record } = result
    const shape = `${record.width}x${record.height} ${record.full.duration}s ${record.fps}fps${record.audio ? ' audio' : ''}${result.source.hdr ? ' HDR' : ''}`
    const label = `  ${String(done).padStart(3)}/${entries.length}  ${record.name}  (${result.kind}, ${shape})`
    if (result.skipped) console.log(`${label}  fresh`)
    else if (opts.dryRun) console.log(`${label}  would write ${result.written} files`)
    else {
      const tiers = result.tierBytes.map(([t, b]) => `${t}:${mb(b)}`).join('  ')
      console.log(`${label}\n         ${tiers}  posters:${mb(result.posterBytes)}  ${result.seconds.toFixed(1)}s`)
    }
    return result
  } catch (error) {
    done++
    failures.push({ entry: entry.file, message: error.message })
    console.error(`  FAIL  ${entry.file} -- ${error.message}`)
    return null
  }
})

const ok = results.filter(Boolean)

// A fresh clip's record is still rebuilt from its probe, and goes in with the rest: that is
// how a manifest from before a field existed picks it up, as the end-of-run write always did.
if (!opts.dryRun && ok.length) {
  for (const { record } of ok) merged.set(record.name, record)
  await saveManifest()
  console.log(`\nmanifest.json  ${merged.size} clips (${ok.length} from this run)`)
}

const written = ok.reduce((n, r) => n + r.written, 0)
const bytes = ok.reduce((n, r) => n + r.bytes, 0)
const elapsed = ((Date.now() - started) / 1000).toFixed(1)
console.log(`${written} files  ${mb(bytes)}  ${elapsed}s`)

if (failures.length) {
  console.error(`\n${failures.length} failed:`)
  for (const f of failures) console.error(`  ${f.entry} -- ${f.message}`)
  process.exit(1)
}
