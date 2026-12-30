# yearbook

A photo yearbook for the family. One page per year, a few paragraphs about how it went, and all of the photos and clips behind a shared passphrase. Mine goes back to 2011.

![The passphrase page: a Times Square ball over the Philadelphia skyline](docs/enter.jpg)

Every year gets:

- a contact sheet on the home page -- click any tile to land on that photo
- a photo grid with a month rail down the side, plus filters for camera, tag, and photos / videos
- a lightbox with "play the year", and links you can share to a single photo
- video clips that loop silently in the grid, and play in full with sound in the lightbox

There are no accounts. There's one passphrase, and getting it right drops the ball and sets off fireworks. 🎆

## The stack

- [Next.js](https://nextjs.org/) 16 + React 19 + TypeScript, hosted on Vercel
- Photos and clips in S3, served through CloudFront
- No database. A folder per year in the bucket *is* the data, and the filenames are the dates
- Two local scripts do the heavy lifting: `sharp` makes 8 sizes of each photo (WebP + AVIF, 120 to 3000px), and `ffmpeg` makes the clips (H.264)

## Try it with your own photos (no AWS)

You'll need Node 20.9+, and Python for a quick file server.

1. Install:

   ```bash
   npm install
   ```

2. Put some photos in `~/yearbook-photos/2025/originals/`. **Filenames have to start with the capture date**, like `20250704-183000-1234.jpg`. That's how they get sorted and captioned. (Lightroom's export presets can do this for you.)

3. Make the sizes:

   ```bash
   npm run derive-sizes -- ~/yearbook-photos/2025
   ```

4. Serve that folder in one terminal:

   ```bash
   python3 -m http.server 8081 --bind 127.0.0.1 --directory ~/yearbook-photos
   ```

5. Run the site against it in another:

   ```bash
   SITE_GATE_DISABLED=true NEXT_PUBLIC_ASSET_PREFIX= NEXT_PUBLIC_ASSET_HOST=http://127.0.0.1:8081 YEARBOOK_MANIFEST_DIR="$HOME/yearbook-photos" npm run dev
   ```

Then open http://localhost:3000/album/2025.

For clips, put them in `~/yearbook-photos/2025/video/` (same filename rule) and run `npm run derive-clips -- ~/yearbook-photos/2025/video`. That one needs `ffmpeg`, and iPhone HDR video needs a build of it with zimg. Homebrew's has it.

## Make it yours

- **`content/albums.ts`** -- the years, and the words under each one. These are my family's, so start here.
- **`lib/tags.ts`** -- the Lightroom keywords that are allowed to show up as filters. Anything not on the list never leaves the server.
- **`.env.example`** -- copy it to `.env.local` and fill it in. Your bucket and CDN go here; if you leave them blank, the site points at mine and you'll get a page of broken images.
- **`lib/ballDrop/`** -- the skyline is Philadelphia, building by building. Yours might not be.
- **`CLAUDE.md`** -- my working notes for Claude Code, with my bucket names and folder paths all through it. The architecture half is worth a read. Swap out the rest.

## Put it online

**1. Make a bucket.** Turn off "Block public access" for bucket policies, then add this policy. It makes the photos and clips readable, and keeps each year's `manifest.json` private (it lists every filename, so you want that).

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Principal": "*",
      "Action": "s3:GetObject",
      "Resource": "arn:aws:s3:::YOUR-BUCKET/v2/*px/*"
    }
  ]
}
```

**2. Make an IAM user for the site.** It only needs to list the bucket and read the manifests.

```json
{
  "Version": "2012-10-17",
  "Statement": [
    { "Effect": "Allow", "Action": "s3:ListBucket", "Resource": "arn:aws:s3:::YOUR-BUCKET" },
    { "Effect": "Allow", "Action": "s3:GetObject", "Resource": "arn:aws:s3:::YOUR-BUCKET/v2/*manifest.json" }
  ]
}
```

**3. Upload a year.** The filters matter: they're what keep your full-size originals and raw video on your laptop.

```bash
aws s3 sync ~/yearbook-photos/2025 s3://YOUR-BUCKET/v2/2025/ --exclude "*" --include "[0-9]*px/*.webp" --include "[0-9]*px/*.avif" --include "manifest.json"
```

And if the year has clips:

```bash
aws s3 sync ~/yearbook-photos/2025/video s3://YOUR-BUCKET/v2/2025/video/ --exclude "*" --include "full/[0-9]*px/*.mp4" --include "loop/[0-9]*s/[0-9]*px/*.mp4" --include "loop/[0-9]*s/poster/[0-9]*px/*.webp" --include "manifest.json"
```

**4. Put CloudFront in front of the bucket.** Optional, but it's a lot faster. `YOUR-BUCKET.s3.amazonaws.com` works as the asset host without it.

**5. Deploy to Vercel** with everything from `.env.example` set for Production and Preview. If the gate's variables are missing, the site returns a 503 instead of quietly opening up.

## Before you put your family on it

- **The passphrase protects the pages, not the image files.** Anyone who has a photo's direct URL can open it. What protects them is that nobody can list the bucket or guess the filenames, so keep the camera's number in the name -- a bare `20250704-183000` is guessable. If you need it airtight, look at CloudFront signed cookies.
- **Keep your fork private if you're writing about your kids.** The gate hides `content/albums.ts` on the site, but a public repo shows it to everyone.
- **Use random words for the passphrase.** Five of them. There's no rate limiter, so the phrase does the work.

## License

[MIT](LICENSE) for the code. The words in `content/albums.ts` and the photos are my family's, and aren't part of that.
