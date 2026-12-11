# Plan: clips as `<video>`, with a size ladder

Written December 2026, for a fresh session to implement.

**Status (December 11, 2026):** steps 2-7 are built and verified against a local fixture. The
four decisions below were confirmed with Karl as recommended. Steps 8 and 9 remain.
Where the build differs from this plan:

- The clip manifest also carries `posterWidths`, parallel to `posterTiers`, because a poster
  srcset needs real widths just as the video tiers do.
- The lightbox video sets `preload: 'none'`. The lightbox renders the slides either side of
  the current one, and without it a clip next to the opened photo buffered its 1200 tier.
- The tier estimates under "Tier choice" assumed a tier's width equals its number. For a 9:16
  clip the 400 file is 226 wide, so measured: desktop portrait tiles fetch 800, and phone
  portraits fetch 1200. Landscape matches the plan: 800 on a phone, 1200 for a wide desktop tile.
- The lightbox does not always play the largest tier. A `<source media="(max-width: 768px)">`
  offers narrow screens the tier the phone grid already fetched for a full-width tile: 800 for
  landscape, 1200 for portrait. On 2025's real clips that cuts a phone's grid-plus-lightbox
  bytes from about 23 MB to about 10 MB, and the lightbox fetches nothing new. Measured in
  the fixture: zero extra MP4 requests on a phone, still 1200 on desktop.
- **Grid and lightbox get different files.** Most clips run well past 12 s (2022: 39 of 52;
  median 18 s, longest 71 s), so the grid loops a silent cut from the middle of the clip, and
  the lightbox plays the whole clip with sound from `full/800px` and `full/1200px`. That
  replaces the decision below to take the first 12 s with audio in every tier. Karl compared
  8, 12, 20 and 24 s loops on 2022 and 2025 and chose 12, and asked to keep all four encoded so
  production can switch. Each length has its own folder, `loop/{N}s/` (with its own posters,
  since a poster is its loop's first frame), and `CLIP_LOOP_SECONDS` picks the one served.
  This supersedes the top-level `400px/` and `poster/` layout below; the album now lists
  `full/800px/`, which every clip has whichever loop is served. "Play the year" waits for a clip to end however long it is, and there is no length cap.
  The phone lightbox no longer reuses the grid's cached file, since that is only the loop.
- An MP4 that is listed but has no clip-manifest entry (the manifest could not be read) plays
  as a bare `<video>` of its listed file (now `full/800px`) instead of rendering as a broken
  `<img>`.
- The script strips the old recipe's `_NN` suffix, so `NAME_50.webp` and `NAME.mov` are one
  clip and the `.mov` wins. It also strips container metadata, including iPhone location.
- The sources are not at `{year}/video/` as assumed above. In 2025 they are inside
  `video/webp/` beside the WebPs, in 2020 at the top of `video/` beside the GIFs, and 2022's
  are in a separate tree, `yearbook assets/full res video/2022/`, one of them under its
  export date. The per-year paths are in CLAUDE.md under Asset Management.
- Step 1 is done: CRF 28 confirmed, and the HDR tonemap matches Apple's own rendering of a
  2022 iPhone HLG frame. The old WebP recipe never tonemapped, so the served 2022 clips are
  off-colour today; the MP4s fix that as well as cutting bytes.

## Goal

Replace the 71 animated-WebP clips with H.264 MP4 at a 400/800/1200 ladder, rendered as
`<video>` that downloads nothing until it scrolls into view. Get it in before 2026's clips are
encoded, so they are made once, in the new format.

## Why

- **Off-screen clips download in full today.** A clip is an `<img>` on the fallback path in
  `components/AlbumContent.tsx`, so every clip in a rendered batch pulls its whole file whether
  anyone scrolls to it or not: 5.5 MB average in 2022, 8.2 MB in 2020, 16.4 MB at worst.
  `preload="none"` plus a poster costs about 120 KB until the tile is on screen. This is the
  main win, and it holds whatever codec is chosen.
- **The files get smaller.** Measured on the largest served clip
  (`v2/2022/video/webp/20220911-105347_40.webp`, 16.4 MB, 1000x563, 144 frames, 12 fps, 12 s).
  Its frames were pulled out with sharp and re-encoded:

  | encode | size | vs WebP | SSIM vs frames |
  |---|---|---|---|
  | animated WebP (served today) | 16.36 MB | 100% | -- |
  | H.264 CRF 23, preset slow | 12.67 MB | 77% | 0.976 |
  | **H.264 CRF 28, preset slow** | **5.78 MB** | **35%** | 0.941 |
  | HEVC CRF 28 | 7.52 MB | 46% | 0.950 |
  | AV1 (SVT) CRF 38 | 5.61 MB | 34% | 0.942 |
  | poster, 800px WebP | 0.12 MB | 0.7% | -- |

  That test re-encoded the WebP's own lossy frames, whose artifacts the encoder has to spend
  bits reproducing, so it understates what encoding from the original `.mov` will do. Confirm the
  CRF against a real source before settling it (step 1).
- **The lightbox gets real playback**: controls, seeking, pause, and sound if the clips keep it.
- **It fixes a current bug.** Clip slides in `pages/album/[aid].tsx` set
  `thumbnail: assetUrl(path)`, the full animated file, so opening the lightbox's thumbnail
  strip on a year with clips downloads every clip in full to draw 100x70 thumbnails.

## Decisions to confirm with Karl first

Each has a recommended default. Ask before step 2.

1. **Codec: H.264 only** (recommended). AV1 measured only about 3% smaller than H.264 at the
   same quality, and Safari decodes AV1 only on the newest hardware. HEVC came out larger.
   One codec, one `<source>`, nothing to negotiate.
2. **Frame rate and length.** Today's recipe takes the first 12 s at 12 fps. Recommended: keep
   the 12 s cap from 0:00 and move to 24 fps, which looks like video rather than a GIF. That
   costs more bytes than 12 fps; measure it in step 1 rather than guessing. An optional per-clip
   start/duration override is listed under "Later".
3. **Audio: keep it** (recommended) where the source has any, as AAC about 96 kbps (roughly
   150 KB per 12 s). The grid always plays muted; the lightbox starts muted with controls, so
   sound is one tap away. GIF and WebP sources have no audio and simply get none.
4. **Top tier: 1200** (recommended), matching `ANIMATED_MAX_WIDTH` in
   `scripts/derive-sizes.mjs` and above today's 1000px. A 1920 tier just for the lightbox is
   possible later; it is only fetched on open.

## Constraint: the work splits between the cloud session and Karl's laptop

The cloud session writes and tests the script and the app code. **It cannot reach the clip
originals.** They are on Karl's laptop under the export folder named in CLAUDE.md, at
`{year}/video/`, next to the served WebP clips. The raw camera files at the bucket root should
not be relied on: they are to be made private. Karl runs the script and the uploads.

For testing in the cloud, use generated clips (`ffmpeg -f lavfi -i testsrc2...`, landscape,
portrait, with and without an audio track), a GIF, and one or two of the public animated WebPs
from the CDN.

## Design

### Bucket layout (under `v2/{year}/video/`)

```
400px/NAME.mp4      always written; it is what the album lists (as 200px/ is for photos)
800px/NAME.mp4      only if the source is at least that big; tiers bound the longest edge
1200px/NAME.mp4
poster/200px/NAME.webp   (and 400, 800, 1200; 120 too if clips ever return to the home previews)
manifest.json       PRIVATE, like the photo manifest
webp/NAME_50.webp   the old clips, left in place and ignored once a year has MP4s
```

- The 400px tier is the listing anchor, so it is always written. A source smaller than 400 is
  encoded at its own size into `400px/`, and the manifest records its true width.
- The clip manifest is its own file, `video/manifest.json`, not a key inside the photo
  manifest. `derive-sizes.mjs` rewrites the photo manifest wholesale, and the two scripts must
  be able to re-run independently without clobbering each other.
- Posters live under `poster/`, never inside a `{width}px/` photo folder, which the album would
  list as photos. That is the same reason `derive-sizes.mjs` uses `poster/`.

### Clip manifest

```jsonc
{
  "year": "2025",
  "clips": [
    {
      "name": "20250301-IMG_1286",   // output basename; must start YYYYMMDD
      "width": 1920, "height": 1080, // display size after rotation
      "duration": 12.0, "fps": 24, "audio": true,
      "tiers": [400, 800, 1200],     // longest-edge folder names
      "widths": [400, 800, 1200],    // real pixel widths, parallel to tiers (portraits differ)
      "posterTiers": [200, 400, 800, 1200]
    }
  ]
}
```

### `scripts/derive-clips.mjs`

A new script, kept apart from `derive-sizes.mjs`: this one is ffmpeg-driven, that one is
sharp-driven. Mirror its conventions: the same argument style, resumable (skip outputs newer
than their source), `--force`, `--dry-run`, and a per-clip summary line with bytes.

- **Input:** `<year>/video/` (or a folder given on the command line), extensions `.mov .mp4 .m4v
  .gif .webp`. Skip the `webp/` subfolder of already-served clips unless it is passed
  explicitly as the source.
- **Name:** the source basename without its extension. Warn and skip anything that does not
  start with `YYYYMMDD`, because sorting, the month rail and the lightbox caption all parse that
  prefix (`keyDate()` in `lib/photos.ts`).
- **Animated WebP input:** ffmpeg 6.1 cannot decode it (tested: `image data not found`).
  Extract frames with sharp (`sharp(src, { page: i })`; `metadata().delay` gives per-frame
  timing) and feed them to ffmpeg as an image sequence. This only matters for a clip whose
  original is gone. Quality is then capped by the WebP.
- **Encode, as a starting point to measure:**
  `-t 12 -vf "fps=24,scale=W:H:force_original_aspect_ratio=decrease:force_divisible_by=2"
  -c:v libx264 -preset slow -crf 28 -profile:v high -pix_fmt yuv420p -movflags +faststart`,
  plus `-c:a aac -b:a 96k` when there is audio, `-an` when there is not.
  - `+faststart` is required. Without it the moov atom sits at the end of the file and
    playback cannot start until the whole file arrives.
  - Even dimensions are required (yuv420p). The measured clip is 563 tall and failed to encode
    until cropped.
- **HDR (important):** iPhones have recorded HLG/Dolby Vision HDR by default since the
  iPhone 12. Encoded naively to 8-bit SDR it comes out flat and washed out. Detect it with
  ffprobe (`color_transfer` of `arib-std-b67` or `smpte2084`) and tonemap to BT.709, e.g.
  `zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,format=yuv420p`
  (needs ffmpeg built with zimg; Homebrew's is). Have Karl eyeball one HDR clip before a batch
  run.
- **Rotation:** ffmpeg auto-rotates using the display matrix by default. Record post-rotation
  width and height in the manifest.
- **Poster:** a frame at about 0.5 s, not frame 0, which is often black or mid-blur. Run it
  through sharp with `derive-sizes.mjs`'s WebP settings (`quality: 80, effort: 6`).
- **Manifest:** merge, don't overwrite. Keep entries for clips not processed in this run, so a
  one-clip re-run doesn't drop the rest.

### Listing (`lib/photos.ts`)

- Add `mp4` to `SUPPORTED_FILES`.
- `listAlbum()` lists `${year}/video/400px` alongside `${year}/video/webp`. **If the year has
  any MP4, drop all of its `video/webp` keys.** New names come from the originals
  (`20220116-1234`) while the old ones carry ffmpeg suffixes (`20220911-105347_40`), so they
  cannot be deduplicated by name. Switching per year avoids needing them to match.
- Add `loadClipManifest(year)`, a copy of `loadManifest()` pointed at `video/manifest.json`,
  with the same cache and the same logging rule (silent on NoSuchKey or ENOENT, logged on
  anything else).
- `listLocalKeys()` and the `YEARBOOK_MANIFEST_DIR` preview need the same two changes.
- `getServerSideProps` in `pages/album/[aid].tsx` passes a `clips` index, keyed by slug like
  `photos`.

### Grid (`components/AlbumContent.tsx`)

- A clip with a manifest entry renders a clip tile instead of the `<img>` fallback. Years not
  yet migrated keep today's WebP `<img>`.
- **The tile has to hold its size before anything loads.** `scrollToPhoto()` in `[aid].tsx`
  re-pins the month-rail jump on every image `load` event, and the justified rows depend on each
  tile knowing its aspect ratio up front. Render the poster as an `<img srcset>` with
  width/height from the manifest, sized exactly like a photo (`sizesFor()` already does the
  math from an aspect ratio), and position the `<video>` over it once it is needed.
- `<video muted loop playsInline preload="none">` with no `src` until the tile is near the
  viewport.
- **One shared IntersectionObserver** for all clip tiles (rootMargin about 200px):
  - On enter: if no `src` yet, pick a tier and set it; then `play()`, catching the rejected
    promise (iOS Low Power Mode blocks autoplay, and the poster simply stays).
  - On leave: `pause()`.
- **Tier choice:** put a pure function in `lib/responsive.ts`, e.g.
  `clipTierFor(meta, cssWidth, dpr)`. It returns the smallest tier whose real width is at least
  `cssWidth * min(dpr, 1.5)`, otherwise the largest. Motion hides softness, so 1.5x is enough.
  Roughly: phone (390 CSS px) -> 800; desktop landscape tile -> 800 to 1200; portrait -> 400.
- `prefers-reduced-motion: reduce` -> no autoplay; show the poster with a small play glyph, and
  let a click open the lightbox as it does today.
- Keep the existing `onImageClick(index)` behaviour on the tile.

### Lightbox (`pages/album/[aid].tsx`)

- Add the `Video` plugin from `yet-another-react-lightbox/plugins/video` (bundled with 3.28).
- Clip slide: `{ type: 'video', width, height, poster: <poster 1200>, sources: [{ src: <largest
  tier mp4>, type: 'video/mp4' }] }`. Lightbox-level `video={{ autoPlay: true, controls: true,
  playsInline: true, muted: true }}`.
- **Do not set `loop` in the lightbox.** The slideshow plugin pauses while a video slide is
  playing and advances when the video publishes "complete" on `ended`. A looping video never
  ends, so "play the year" would stall on the first clip. (The grid loops; the lightbox
  doesn't.)
- `thumbnail:` for a clip becomes its 200px poster. That is the bug fix above.
- `#photo=` deep links and the copy-link button work on slugs and need no change. Check that a
  link to a clip still opens it.

### Home page

No change. PR #25 already keeps clips out of both previews. Bringing them back as posters is an
optional follow-up.

## Steps

1. **Settle the encode on a real source (Karl, about 10 min).** Run the step-2 script, or the
   raw ffmpeg line, on two or three real `.mov` files, including one HDR iPhone clip, at CRF
   26/28/30 and 12 vs 24 fps. Compare size and look, then fix the defaults. The cloud session
   can prepare the exact commands.
2. **Write `scripts/derive-clips.mjs`** and test it in the cloud on generated clips: landscape,
   portrait, smaller than 400, with audio, GIF, animated WebP, and a re-run (should skip all)
   and `--force`. Add `npm run derive-clips`.
3. **Listing and manifest loader** (`lib/photos.ts`), keeping old years on WebP.
4. **Grid clip tile** plus `clipTierFor()`.
5. **Lightbox video slides** and the thumbnail fix.
6. **Verify locally** with a fixture under `YEARBOOK_MANIFEST_DIR` and a local static server as
   `NEXT_PUBLIC_ASSET_HOST` (the preview recipe in CLAUDE.md). Use Playwright, desktop and
   phone widths:
   - No `.mp4` requests on first load; the first is fired only when a clip tile scrolls in.
   - The clip pauses when scrolled away.
   - The phone viewport fetches the 800 tier, and portrait tiles on desktop fetch 400.
   - The lightbox plays with controls, and "play the year" advances past a clip after it ends.
   - The thumbnail strip requests posters, not MP4s.
   - The month-rail jump still lands on its target in a year with clips.
   - A year with no clip manifest still renders its WebP clips.
   - `npm run lint`, `npx tsc --noEmit`, `npm run build`.
7. **Update CLAUDE.md:**
   - Replace the ffmpeg WebP recipe in Asset Management with `derive-clips` and the upload
     below.
   - Rewrite **Video clips** (outstanding items 2 and 3 change).
   - Update the Album Page listing line and the AlbumContent bullets.
   - Update step 4 of **Adding a New Year**.
8. **Ship the code.** It is a no-op until a year has MP4s, so it can merge before any upload.
9. **Migrate per year (Karl):** 2025 first (4 clips), then 2022 (52), then 2020 (15, GIF
   sources, so they encode straight from GIF). 2026's clips go straight into the new pipeline.
   For each year:

   ```bash
   npm run derive-clips -- "<export folder>/2025/video"
   ```

   ```bash
   aws s3 sync "<export folder>/2025/video" s3://yearbook-assets/v2/2025/video/ --profile default --acl public-read --exclude "*" --include "full/[0-9]*px/*.mp4" --include "loop/[0-9]*s/[0-9]*px/*.mp4" --include "loop/[0-9]*s/poster/[0-9]*px/*.webp"
   ```

   ```bash
   aws s3 cp "<export folder>/2025/video/manifest.json" s3://yearbook-assets/v2/2025/video/manifest.json --profile default
   ```

   The sync is an allowlist, like the photo one since PR #25, so the raw `.mov` files sitting in
   the same folder never match. The manifest goes up with no ACL, so it is private.

   Then check:
   - An MP4 returns 200 with `content-type: video/mp4`.
   - `curl -sI -r 0-1 <mp4 url>` returns **206**. Safari will not play video without range
     support. S3 and CloudFront both provide it; this just confirms it.
   - The clip manifest returns 403.
   - The album plays.

   New paths need no invalidation.
10. **Clean up (Karl, once happy):** delete `v2/{year}/video/webp/` for migrated years. The
    listing already ignores it, so this only saves space and can wait.

## Later, not in this pass

- Per-clip loop start overrides (a small `video/trims.json`) for clips whose best moment
  isn't in the middle.
- A 1920 lightbox tier.
- Clip posters in the home page previews.
- AVIF posters.
- **A lighter version for slow connections.** Measured December 11, 2026 on two real 2025
  clips (IMG_1286 / IMG_2924, 4K HLG). The README's pre-2023 GIF recipes were low quality and
  still heavy. The smallest, `-r 15 -vf scale=300:300 -t 10`, gave 2.28 / 2.79 MB. The 600px
  one gave 7.52 / 8.37 MB. Neither tonemaps, so on HDR sources they also come out washed out.
  The same small sizes as H.264, 12 s, no audio:

  | encode | IMG_1286 | IMG_2924 |
  |---|---|---|
  | old GIF, 300px, 15 fps, 10 s | 2.28 MB | 2.79 MB |
  | H.264 300px, 12 fps, CRF 32 | 0.15 MB | 0.22 MB |
  | H.264 300px, 12 fps, CRF 28 | 0.28 MB | 0.38 MB |
  | H.264 400px, 12 fps, CRF 30 | 0.37 MB | 0.48 MB |
  | 400 tier as shipped (CRF 28, 24 fps, audio) | 0.70 MB | 0.99 MB |

  So a "lite" tier at 300px / 12 fps / CRF 32 / no audio would be 4-5x lighter than the 400
  tier, and about a tenth of the old GIF. Detecting a slow connection is the hard part:
  `navigator.connection` (`saveData`, `effectiveType`) exists only in Chromium, and Safari --
  every iPhone -- has none of it. Serving Safari would need a measured estimate, e.g. from the
  Resource Timing of the posters already loaded.

## Out of scope but related

The raw camera files at the bucket root (`2022/video/*.mov`, `2016/3000px/*.mp4`) are public
and at least one carries GPS. Karl is making them private with `put-object-acl`, separately
from this work. Don't delete them until someone checks they are copies of the originals in
`yearbook assets/full res video/2022/`, which cover all 52 served 2022 clips.
