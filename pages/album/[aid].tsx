import '../../styles/Home.module.css'

import { GetServerSidePropsContext } from 'next';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import AlbumContent, { photoDomId } from '../../components/AlbumContent';
import AlbumFilters from '../../components/AlbumFilters';
import TimelineRail from '../../components/TimelineRail';

import styled, { ThemeProvider } from "styled-components";
import { lightTheme, darkTheme, GlobalStyles, THEMES } from '../../ThemeConfig';
import { assetUrl } from '../../AssetConfig';
import { formatKeyDate, keyDate, listAlbum, loadClipManifest, loadManifest, monthMarkers, MonthMarker } from '../../lib/photos';
import {
  ClipIndex,
  clipSources,
  DEFAULT_LOOP_SECONDS,
  indexClips,
  indexPhotos,
  largestPoster,
  largestTier,
  PhotoIndex,
  photoSlug,
  smallestPoster,
  tierUrl,
} from '../../lib/responsive';
import { AlbumFilter, applyFilter, filterFacets, filterKey, isFiltered, NO_FILTER } from '../../lib/filters';
import { FEATURES } from '../../lib/features';
import Link from 'next/link';
import { TopBar, MainContentWrapper, MainContent, Header, LightSwitch } from '../../components/SharedComponents';

import Lightbox from "yet-another-react-lightbox";
import Captions from "yet-another-react-lightbox/plugins/captions";
import Counter from "yet-another-react-lightbox/plugins/counter";
import Fullscreen from "yet-another-react-lightbox/plugins/fullscreen";
import Slideshow from "yet-another-react-lightbox/plugins/slideshow";
import Thumbnails from "yet-another-react-lightbox/plugins/thumbnails";
import Video from "yet-another-react-lightbox/plugins/video";
import Zoom from "yet-another-react-lightbox/plugins/zoom";
import "yet-another-react-lightbox/styles.css";
import "yet-another-react-lightbox/plugins/captions.css";
import "yet-another-react-lightbox/plugins/counter.css";
import "yet-another-react-lightbox/plugins/thumbnails.css";

interface IAlbumProps {
  data: string[],
  year: string,
  // Empty for any year that has not been through scripts/derive-sizes.mjs yet.
  photos: PhotoIndex,
  avifMinWidth: number | null,
  // Empty for any year whose clips have not been through scripts/derive-clips.mjs.
  clips: ClipIndex,
}

// Which of the encoded loop lengths the grid plays. Every length is uploaded, so changing
// this needs only a redeploy (Vercel applies env changes to new deployments). Anything that is
// not a positive number means the default.
function loopSeconds(): number {
  const seconds = Number(process.env.CLIP_LOOP_SECONDS)
  return Number.isFinite(seconds) && seconds > 0 ? seconds : DEFAULT_LOOP_SECONDS
}

export async function getServerSideProps(context: GetServerSidePropsContext) {
  const aid = String(context.query.aid)

  // The listing and the manifests are independent reads, and either manifest is allowed to
  // be absent -- both resolve to null rather than throwing for an unprocessed year.
  const [data, manifest, clipManifest] = await Promise.all([
    listAlbum(aid),
    loadManifest(aid),
    loadClipManifest(aid),
  ])

  return {
    props: {
      data,
      year: aid,
      photos: indexPhotos(manifest),
      avifMinWidth: manifest?.avifMinWidth ?? null,
      clips: indexClips(clipManifest, loopSeconds()),
    },
  };
}

// Leaves a jumped-to photo clear of the header rather than tucked under it.
const HEADER_OFFSET = 80;

// How long a jump keeps correcting for images loading in above it: it stops once nothing
// new has arrived for QUIET_MS, and never holds on past MAX_PIN_MS.
const QUIET_MS = 2500;
const MAX_PIN_MS = 30000;

// How long after a lightbox slide appears to check that its clip started (see
// startCurrentVideo). The plugin's own play() has settled by then, and it is well inside the
// second for which Safari carries a click's permission to play sound into a timer.
const START_CHECK_MS = 300;

// Marks a lightbox clip muted by startCurrentVideo, so the volume listener can tell that
// mute from the viewer's own.
const AUTO_MUTED = 'autoMuted';

const readPhotoHash = () => {
  const match = /#photo=([^&]+)/.exec(window.location.hash);
  return match ? decodeURIComponent(match[1]) : null;
};

const Album = ({ data: allImages, year, photos, avifMinWidth, clips }: IAlbumProps) => {
  const [theme, setTheme] = useState(THEMES.DARK.name);
  const [filter, setFilter] = useState<AlbumFilter>(NO_FILTER);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [lightboxIndex, setLightboxIndex] = useState(0);
  const [autoplay, setAutoplay] = useState(false);
  const [activeMonth, setActiveMonth] = useState<number | null>(null);
  const [copied, setCopied] = useState(false);
  // Whether lightbox clips play with sound: on until the viewer mutes one, then remembered
  // for the clips after it, as long as the page is open.
  const [lightboxSound, setLightboxSound] = useState(true);

  const albumRef = useRef<AlbumContent>(null);
  // Bumped on every jump so an in-flight settle loop knows it has been superseded.
  const jumpToken = useRef(0);

  // Everything below -- grid, timeline rail, lightbox, shared links -- works on `images`,
  // the filtered list, so indices stay consistent between them. With the flag off, or no
  // filter set, it is the album's own array.
  const images = useMemo(
    () => (FEATURES.albumFilters ? applyFilter(allImages ?? [], photos ?? {}, filter) : allImages),
    [allImages, photos, filter]
  );
  const facets = useMemo(
    () => filterFacets(allImages ?? [], photos ?? {}, filter),
    [allImages, photos, filter]
  );

  const changeFilter = useCallback((next: AlbumFilter) => {
    // Abandon any jump still re-pinning a tile: its index belongs to the old list.
    jumpToken.current += 1;
    setActiveMonth(null);
    setFilter(next);
  }, []);

  const markers = useMemo(() => monthMarkers(images ?? []), [images]);
  const slugs = useMemo(() => (images ?? []).map(photoSlug), [images]);

  // The lightbox gets the same ladder the grid does, so a phone opening a photo pulls a
  // 1200px file rather than the full 3000px one. WebP only: the lightbox renders a plain
  // <img srcset>, with no <picture> to fall back from, so it cannot serve AVIF without
  // breaking the browsers that lack it.
  const slides = useMemo(
    () =>
      (images ?? []).map((path: string) => {
        const slug = photoSlug(path);
        const meta = photos?.[slug];
        const clip = path.endsWith('.mp4') ? clips?.[slug] : undefined;
        const title = formatKeyDate(path) ?? undefined;

        // A real video slide: controls, seeking, sound one tap away. It plays the whole clip,
        // where the grid only loops the middle of it, sized for the screen (see clipSources).
        // The poster is the loop's first frame, so it can differ from the clip's opening.
        // The thumbnail is the smallest poster; before this, a clip's thumbnail was the clip
        // itself, so opening the strip on a year with clips downloaded every one in full.
        if (clip) {
          return {
            type: 'video' as const,
            width: clip.width,
            height: clip.height,
            poster: largestPoster(year, clip),
            thumbnail: smallestPoster(year, clip),
            title,
            sources: clipSources(year, clip),
          };
        }

        // Listed as an MP4 but missing from the clip manifest, which only happens when the
        // manifest could not be read: play the listed file, with no poster to show first.
        if (path.endsWith('.mp4')) {
          return {
            type: 'video' as const,
            title,
            sources: [{ src: assetUrl(path), type: 'video/mp4' }],
          };
        }

        if (!meta) {
          return {
            src: assetUrl(path.replace('200px', '3000px')),
            thumbnail: assetUrl(path),
            title,
          };
        }

        return {
          src: largestTier(year, meta),
          thumbnail: assetUrl(path),
          title,
          width: meta.width,
          height: meta.height,
          srcSet: meta.tiers.map((tier, i) => ({
            src: tierUrl(year, tier, meta.name, 'webp'),
            width: meta.widths[i],
            height: Math.round((meta.widths[i] * meta.height) / meta.width),
          })),
        };
      }),
    [images, photos, clips, year]
  );

  const toggleTheme = () => {
    setTheme(theme == THEMES.LIGHT.name ? THEMES.DARK.name : THEMES.LIGHT.name);
  }

  // Reveals enough of the grid to reach `index` and parks that photo under the header.
  //
  // Jumping to December means rendering hundreds of tiles at once, and a tile whose image
  // hasn't loaded has no intrinsic width -- so the justified rows re-wrap and everything
  // below shifts by thousands of pixels as the images arrive. One scroll lands nowhere near
  // the target, and a fixed-duration retry loop gives up while photos are still arriving.
  // So we re-pin the target every time an image finishes loading, until the album goes quiet
  // -- and bail out the moment the reader takes over.
  const scrollToPhoto = useCallback((index: number) => {
    const token = ++jumpToken.current;

    albumRef.current?.revealThrough(index, () => {
      const grid = document.getElementById('page-main-grid');
      if (!grid) return;

      const started = Date.now();
      let cancelled = false;
      let quietTimer: ReturnType<typeof setTimeout>;
      let pinQueued = false;

      const cancel = () => { cancelled = true; stop(); };

      const stop = () => {
        clearTimeout(quietTimer);
        window.removeEventListener('wheel', cancel);
        window.removeEventListener('touchstart', cancel);
        window.removeEventListener('keydown', cancel);
        // `load` doesn't bubble, so this listener has to capture.
        grid.removeEventListener('load', onImageLoad, true);
      };

      const pin = () => {
        if (cancelled || token !== jumpToken.current) return stop();

        const target = document.getElementById(photoDomId(index));
        if (!target) return stop();

        const drift = target.getBoundingClientRect().top - HEADER_OFFSET;
        if (Math.abs(drift) >= 2) {
          window.scrollBy({ top: drift, behavior: 'auto' });
        }
      };

      // Coalesce the burst of loads that fire together into one correction per frame.
      const queuePin = () => {
        if (pinQueued) return;
        pinQueued = true;
        window.requestAnimationFrame(() => {
          pinQueued = false;
          pin();
        });
      };

      const onImageLoad = () => {
        queuePin();
        // Each arriving photo extends the window; when they stop, so do we. The gap is
        // generous because these are 2000px files off the CDN -- a second between two
        // arrivals is normal, and giving up early leaves the target halfway up the page.
        clearTimeout(quietTimer);
        if (Date.now() - started < MAX_PIN_MS) {
          quietTimer = setTimeout(stop, QUIET_MS);
        }
      };

      window.addEventListener('wheel', cancel, { passive: true });
      window.addEventListener('touchstart', cancel, { passive: true });
      window.addEventListener('keydown', cancel);
      grid.addEventListener('load', onImageLoad, true);

      pin();
      quietTimer = setTimeout(stop, QUIET_MS);
    });
  }, []);

  // Runs just after each lightbox slide appears, and starts its clip if the plugin's own
  // play() did not. Two ways that happens:
  //
  // - Safari leaves the clip black at 0:00. The Video plugin calls play() as it creates the
  //   element, and WebKit marks it playing but never starts loading a preload="none" video
  //   started that early (reproduced in WebKit, December 2026; Chrome loads it). A load()
  //   and a fresh play() get it going.
  // - The browser refused to play it with sound. Opening a clip is a click or a key press,
  //   which normally allows sound; "play the year" advancing on its own, or a #photo= link
  //   opened cold, is not. Then it plays muted rather than not at all -- otherwise the
  //   slideshow would stall -- and the viewer's sound setting is left as it was.
  //
  // Anything else -- loading, playing, or refused even muted (Safari in Low Power Mode, which
  // then shows the poster and its play button) -- is left alone. Non-current slides are
  // `inert`, which is how the current one is found.
  const startCurrentVideo = useCallback(() => {
    setTimeout(() => {
      const video = document.querySelector<HTMLVideoElement>('.yarl__slide:not([inert]) video');
      if (!video || video.ended) return;

      const stalled =
        !video.paused &&
        video.readyState === HTMLMediaElement.HAVE_NOTHING &&
        video.networkState !== HTMLMediaElement.NETWORK_LOADING;
      const notStarted = video.paused && video.currentTime === 0;
      if (!stalled && !notStarted) return;

      if (stalled) video.load();
      video.play().catch((error: unknown) => {
        if (!(error instanceof DOMException) || error.name !== 'NotAllowedError' || video.muted) return;
        video.dataset[AUTO_MUTED] = '1';
        video.muted = true;
        video.play().catch(() => {});
      });
    }, START_CHECK_MS);
  }, []);

  // Follows the viewer's mute button, and only theirs: a mute done above, for a refusal, is
  // flagged and skipped. volumechange does not bubble, so this listens in the capture phase.
  useEffect(() => {
    if (!lightboxOpen) return;
    const onVolumeChange = (event: Event) => {
      const video = event.target;
      if (!(video instanceof HTMLVideoElement) || !video.closest('.yarl__root')) return;
      if (video.dataset[AUTO_MUTED]) {
        delete video.dataset[AUTO_MUTED];
        return;
      }
      setLightboxSound(!video.muted);
    };
    document.addEventListener('volumechange', onVolumeChange, true);
    return () => document.removeEventListener('volumechange', onVolumeChange, true);
  }, [lightboxOpen]);

  const openLightbox = useCallback((index: number) => {
    setAutoplay(false);
    setLightboxIndex(index);
    setLightboxOpen(true);
  }, []);

  const jumpToMonth = useCallback((marker: MonthMarker) => {
    setActiveMonth(marker.month);
    scrollToPhoto(marker.index);
  }, [scrollToPhoto]);

  const onVisibleIndexChange = useCallback((index: number) => {
    const parsed = keyDate(images?.[index] ?? '');
    if (parsed) setActiveMonth(parsed.month);
  }, [images]);

  const playTheYear = useCallback(() => {
    setAutoplay(true);
    setLightboxIndex(0);
    setLightboxOpen(true);
  }, []);

  const copyPhotoLink = useCallback(() => {
    const slug = slugs[lightboxIndex];
    if (!slug) return;

    const url = `${window.location.origin}${window.location.pathname}#photo=${encodeURIComponent(slug)}`;
    navigator.clipboard?.writeText(url).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    });
  }, [slugs, lightboxIndex]);

  // Opening a shared link: find the photo named in the fragment, page the grid out to it,
  // and open it straight into the lightbox.
  useEffect(() => {
    const slug = readPhotoHash();
    if (!slug) return;

    const index = slugs.indexOf(slug);
    if (index < 0) return;

    scrollToPhoto(index);
    // The fragment never reaches the server, so this can't be initial state without a
    // hydration mismatch: it has to be read after mount, and then the lightbox opened.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLightboxIndex(index);
    setLightboxOpen(true);
    // Only on first paint -- later hash writes come from the lightbox itself.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!allImages || !images) return <div>loading...</div>

  const activeTheme = theme == THEMES.LIGHT.name ? lightTheme : darkTheme

  return (
    <ThemeProvider theme={activeTheme}>
      <GlobalStyles />
      <TopBar></TopBar>
      <MainContentWrapper id='page-main-grid'>
        <MainContent>
          <AlbumHeader>
            <TitleRow>
              <h1 style={{ margin: '6px'}}><Link href='/'>←</Link> { year }</h1>
              {FEATURES.albumFilters && (
                <FiltersSlot>
                  <AlbumFilters filter={filter} facets={facets} onChange={changeFilter} />
                </FiltersSlot>
              )}
            </TitleRow>
            <HeaderActions>
              <PlayButton type="button" onClick={playTheYear} title={`Play all ${images.length} in order`}>
                ▶ play the year
              </PlayButton>
              <LightSwitch onClick={toggleTheme}>{activeTheme.icon}</LightSwitch>
            </HeaderActions>
          </AlbumHeader>
          <TimelineRail markers={markers} activeMonth={activeMonth} onJump={jumpToMonth} />
          {FEATURES.albumFilters && images.length === 0 && isFiltered(filter) && (
            <EmptyState>
              Nothing in {year} matches.{' '}
              <button type="button" onClick={() => changeFilter(NO_FILTER)}>show everything</button>
            </EmptyState>
          )}
          <AlbumContent
            // AlbumContent copies its items into state and pages through them in batches, so
            // a new list needs a fresh instance rather than new props.
            key={filterKey(filter)}
            ref={albumRef}
            items={images}
            year={year}
            photos={photos}
            avifMinWidth={avifMinWidth}
            clips={clips}
            onImageClick={openLightbox}
            onVisibleIndexChange={onVisibleIndexChange}
          />
          <Lightbox
            open={lightboxOpen}
            close={() => {
              setLightboxOpen(false);
              setAutoplay(false);
              // Drop the fragment so a refresh doesn't reopen the photo, and leave the
              // grid parked on whatever you were just looking at.
              history.replaceState(null, '', window.location.pathname);
              scrollToPhoto(lightboxIndex);
            }}
            index={lightboxIndex}
            slides={slides}
            plugins={[Captions, Counter, Fullscreen, Slideshow, Thumbnails, Video, Zoom]}
            // Sound on unless the viewer has muted a clip; startCurrentVideo falls back to
            // muted where the browser refuses sound.
            //
            // No `loop`, deliberately, though the grid loops. The slideshow holds on a video
            // slide while it plays and moves on when it publishes "complete", on `ended`. A
            // looping video never ends, so "play the year" would stall on the first clip.
            //
            // preload 'none' because the lightbox renders the slides either side of the
            // current one: without it, opening a photo next to a clip buffered that clip's
            // largest tier (10 s of it, measured) for a slide nobody had moved to. The current
            // slide still starts at once -- autoPlay calls play(), which overrides it -- except
            // in Safari, which needs startCurrentVideo() above. 'metadata' also fixes Safari,
            // but costs about 5 s of every clip within two slides of the one on screen.
            video={{ autoPlay: true, controls: true, playsInline: true, muted: !lightboxSound, preload: 'none' }}
            on={{
              entered: startCurrentVideo,
              view: ({ index }) => {
                startCurrentVideo();
                setLightboxIndex(index);
                const slug = slugs[index];
                if (slug) history.replaceState(null, '', `#photo=${encodeURIComponent(slug)}`);
              },
            }}
            slideshow={{ autoplay, delay: 3000 }}
            // showToggle is what actually renders the 'thumbnails' toolbar button below --
            // without it the plugin ignores the entry and the toolbar prints the bare word.
            thumbnails={{ width: 100, height: 70, borderRadius: 4, vignette: false, showToggle: true }}
            counter={{ container: { style: { top: 'unset', bottom: 0 } } }}
            carousel={{ finite: true }}
            toolbar={{
              buttons: [
                <button
                  key="copy-link"
                  type="button"
                  className="yarl__button"
                  onClick={copyPhotoLink}
                  title="Copy a link to this photo"
                >
                  {copied ? '✓ copied' : '🔗 link'}
                </button>,
                'slideshow',
                'thumbnails',
                'fullscreen',
                'zoom',
                'close',
              ],
            }}
          />
        </MainContent>
      </MainContentWrapper>
    </ThemeProvider>
  );
}

const EmptyState = styled.p`
  margin: 40px 6px;
  opacity: 0.7;

  button {
    background: none;
    border: none;
    color: inherit;
    cursor: pointer;
    font: inherit;
    padding: 0;
    text-decoration: underline;
  }
`;

// The filters sit beside the title, taking whatever width the header's actions leave, and
// wrap under the title when that runs out. On a phone that leftover is too narrow to hold
// even the photo/video buttons, so below the breakpoint TitleRow steps out of the layout
// and the filters move to a full-width row under the title and the actions.
const AlbumHeader = styled(Header)`
  @media (max-width: 768px) {
    flex-wrap: wrap;
  }
`;

const TitleRow = styled.div`
  display: flex;
  flex: 1;
  flex-wrap: wrap;
  align-items: center;
  column-gap: 12px;
  min-width: 0;

  @media (max-width: 768px) {
    display: contents;
  }
`;

const FiltersSlot = styled.div`
  @media (max-width: 768px) {
    order: 1;
    flex-basis: 100%;
  }
`;

const HeaderActions = styled.div`
  align-self: flex-start;
  display: flex;
  align-items: center;
  gap: 4px;
`;

const PlayButton = styled.button`
  background: none;
  border: 1px solid ${({ theme }) => theme.text};
  border-radius: 999px;
  color: ${({ theme }) => theme.text};
  cursor: pointer;
  font-family: inherit;
  font-size: 12px;
  letter-spacing: 0.06em;
  opacity: 0.65;
  padding: 6px 12px;
  transition: opacity 0.2s ease;

  &:hover {
    opacity: 1;
  }
`;

export default Album
