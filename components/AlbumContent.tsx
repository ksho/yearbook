import React, { Component, useEffect, useRef } from 'react';

import styled, { css } from 'styled-components';
import { assetUrl } from '../AssetConfig';
import {
  ClipIndex,
  ClipMeta,
  clipTierFor,
  clipUrl,
  fallbackSrc,
  PhotoIndex,
  photoSlug,
  posterFallback,
  posterSrcSet,
  sizesFor,
  srcSetFor,
} from '../lib/responsive';
// import LazyImage from './LazyImage';

const BATCH_SIZE = 15;

const IMAGE_SIZES = {
  SMALL: '200px',
  MEDIUM_OLD: '1000px',
  MEDIUM: '2000px',
  LARGE: '3000px',
}

// Every rendered tile carries its absolute index in the album so the timeline rail can
// scroll to one and so we can work out which photo is currently under the header.
export const PHOTO_INDEX_ATTR = 'data-photo-index';
export const photoDomId = (index: number) => `photo-${index}`;

// The first row is above the fold on any viewport. Marking it lazy costs the largest
// contentful paint a layout pass before the fetch even starts, so those tiles load eagerly
// and at high priority; everything past them stays lazy.
const EAGER_COUNT = 4;

interface IOwnProps {
  items: string[],
  year: string,
  onImageClick: (index: number) => void,
  onVisibleIndexChange?: (index: number) => void,
  // Manifest entries keyed by filename-without-extension. Present only for years that have
  // been regenerated; anything missing falls back to the single-size <img> below.
  photos?: PhotoIndex,
  avifMinWidth?: number | null,
  // Clip manifest entries, same keying. Present only for years whose clips have been through
  // scripts/derive-clips.mjs; a year still on animated WebP keeps its <img> tiles.
  clips?: ClipIndex,
}

interface IOwnState {
  items: string[],
  imageSizeMed: string,
  imageSizeLarge: string,
  renderItems: string[],
  offset: number,
  intervalId?: ReturnType<typeof setInterval>,
}

export default class AlbumContent extends Component<IOwnProps, IOwnState> {
  private visibleIndex = -1;
  private scanQueued = false;

  constructor (props: IOwnProps) {
    super(props);
    const { year, items } = props;
    // Seed the first batch here rather than in componentDidMount so it is present in the
    // server-rendered HTML -- otherwise the markup ships with no <img> tags at all and the
    // browser's preload scanner can't start fetching until the bundle has hydrated.
    this.state = {
      items,
      imageSizeMed: ['2025', '2024', '2023', '2013', '2012', '2011'].includes(year) ? IMAGE_SIZES.MEDIUM : IMAGE_SIZES.MEDIUM_OLD,
      imageSizeLarge: IMAGE_SIZES.LARGE,
      renderItems: items.slice(0, BATCH_SIZE),
      offset: BATCH_SIZE,
      intervalId: undefined,
    }
  }

  componentDidMount() {
    document.addEventListener('scroll', this.onScroll, { passive: true });

    const intervalId = setInterval(this.trackScrolling, 500);
    this.setState({ intervalId: intervalId });

    // Highlight the month you land on, before any scrolling happens.
    this.scanVisible();
  }

  componentWillUnmount() {
    const { intervalId } = this.state;

    document.removeEventListener('scroll', this.onScroll);

    // Use intervalId from the state to clear the interval
    if (intervalId) {
      clearInterval(intervalId);
    }
  }

  getImageUrlBySize(path: string, size: string) {
    // Experimenting with future full video support
    // if (size === '3000px' && path.indexOf('.gif') > 0) {
    //   return assetUrl(path.replace('.gif', '.mov'));
    // } else {
    //   return assetUrl(path.replace('200px', size));
    // }

    return assetUrl(path.replace(IMAGE_SIZES.SMALL, size));
  }

  isBottom(el: HTMLElement) {
    // 1000px from the bottom
    return el.getBoundingClientRect().bottom <= window.innerHeight + 1500;
  }

  // Renders every batch up to and including `index`, then runs `done` once those tiles are
  // actually in the DOM. The timeline rail uses this to reach a month far down the album
  // that lazy loading hasn't gotten to yet.
  revealThrough = (index: number, done?: () => void) => {
    const { items, offset } = this.state;

    if (index < offset) {
      done?.();
      return;
    }

    // Round up to a whole batch past the target so the jump lands mid-run rather than
    // right at the loading edge.
    const newOffset = Math.min(items.length, (Math.floor(index / BATCH_SIZE) + 2) * BATCH_SIZE);

    this.setState({ renderItems: items.slice(0, newOffset), offset: newOffset }, done);
  };

  onScroll = () => {
    this.trackScrolling();
    this.scanVisible();
  };

  // Reports the topmost photo still on screen so the rail can highlight the month you are
  // actually looking at. rAF-throttled because it touches layout for every rendered tile.
  scanVisible = () => {
    const { onVisibleIndexChange } = this.props;
    if (!onVisibleIndexChange || this.scanQueued) return;

    this.scanQueued = true;
    window.requestAnimationFrame(() => {
      this.scanQueued = false;

      const tiles = document.querySelectorAll<HTMLElement>(`[${PHOTO_INDEX_ATTR}]`);
      for (const tile of Array.from(tiles)) {
        // First tile whose bottom edge is still below the top of the viewport.
        if (tile.getBoundingClientRect().bottom > 80) {
          const index = Number(tile.getAttribute(PHOTO_INDEX_ATTR));
          if (!Number.isNaN(index) && index !== this.visibleIndex) {
            this.visibleIndex = index;
            onVisibleIndexChange(index);
          }
          return;
        }
      }
    });
  };

  trackScrolling = () => {
    const { items, offset } = this.state;

    const wrappedElement = document.getElementById('page-main-grid');
    if (wrappedElement && this.isBottom(wrappedElement) && (items.length > offset)) {
      // Rudimentary lazy loading.
      const newOffset = offset + BATCH_SIZE;

      this.setState({
        items,
        renderItems: items.slice(0, newOffset),
        offset: newOffset,
      });
    }
  };

  childElements = (imagePaths: string[]) => {
      const { imageSizeMed } = this.state;
      const { onImageClick, year, photos, avifMinWidth, clips } = this.props;

      return imagePaths.map((p: string, index: number) => {
        const slug = photoSlug(p);
        const meta = photos?.[slug];
        const clip = p.endsWith('.mp4') ? clips?.[slug] : undefined;
        const eager = index < EAGER_COUNT;

        if (clip) {
          return (
            <ClipTile
              key={index}
              index={index}
              year={year}
              clip={clip}
              eager={eager}
              onClick={() => onImageClick(index)}
            />
          );
        }

        const shared = {
          onClick: () => onImageClick(index),
          style: { cursor: 'pointer' },
          loading: (eager ? 'eager' : 'lazy') as 'eager' | 'lazy',
          fetchPriority: (eager ? 'high' : 'auto') as 'high' | 'auto',
        };

        // An MP4 with no clip-manifest entry only happens when the manifest could not be read
        // (loadClipManifest logs why). There is no poster, size or loop to draw it with, so
        // play the full/800px file it was listed as, whole and muted: heavy, but a clip rather
        // than a broken image.
        if (!meta && p.endsWith('.mp4')) {
          return (
            <ItemWrapper key={index} id={photoDomId(index)} {...{ [PHOTO_INDEX_ATTR]: index }}>
              <FlexVideo
                src={assetUrl(p)}
                onClick={shared.onClick}
                style={shared.style}
                muted
                loop
                playsInline
                autoPlay
                preload="metadata"
              />
            </ItemWrapper>
          );
        }

        // No manifest entry: an album year that predates the size ladder, or a clip from a
        // year still on animated WebP under {year}/video/webp. Render exactly what this
        // component always rendered.
        if (!meta) {
          return (
            <ItemWrapper key={index} id={photoDomId(index)} {...{ [PHOTO_INDEX_ATTR]: index }}>
              <FlexImage src={this.getImageUrlBySize(p, imageSizeMed)} {...shared} />
            </ItemWrapper>
          );
        }

        const sizes = sizesFor(meta);
        const avif = srcSetFor(year, meta, 'avif', avifMinWidth ?? null);
        const webp = srcSetFor(year, meta, 'webp', avifMinWidth ?? null);

        return (
          <ItemWrapper key={index} id={photoDomId(index)} {...{ [PHOTO_INDEX_ATTR]: index }}>
            <Picture>
              {avif && <source type="image/avif" srcSet={avif} sizes={sizes} />}
              <FlexImage
                src={fallbackSrc(year, meta)}
                srcSet={webp ?? undefined}
                sizes={sizes}
                // Gives the tile an aspect ratio before the photo arrives, so the justified
                // rows stop re-wrapping as images land.
                width={meta.width}
                height={meta.height}
                {...shared}
              />
            </Picture>
          </ItemWrapper>
        );
      });
    };

  render() {
    const { renderItems } = this.state;

    return (
      <GridWrapper>
        {this.childElements(renderItems)}
        <span></span>
      </GridWrapper>
    )
  }
}



// --- clip tiles -------------------------------------------------------------------
//
// A clip renders as its poster, sized exactly like a photo, with a <video> laid over it that
// has no src until the tile comes near the viewport. The poster is what holds the tile's
// shape: the justified rows need every tile's aspect ratio before anything loads, and the
// month-rail jump in pages/album/[aid].tsx re-pins on each image `load`, which a poster fires
// and a <video> would not. Nothing about the MP4 is fetched until it is about to be seen.

// Two observers for every clip tile on the page, rather than two per tile. `near` loads the
// MP4 a little before the tile scrolls in, so it is buffered when it arrives; `seen` plays it
// once it is actually on screen and pauses it when it leaves.
//
// They are separate because Safari refuses play() on a muted video that is not yet visible
// (NotAllowedError, reproduced in WebKit). With one observer at a 200px margin, a clip whose
// play() landed in that margin never got another call -- the tile was still "intersecting"
// as it scrolled on -- and sat on its poster. Chrome allows it, so it only showed in Safari.
// `seen` fires again at half-visible, a second chance should the first sliver be refused.
const CLIP_ROOT_MARGIN = '200px';
const CLIP_SEEN_THRESHOLDS = [0, 0.5];

interface ClipHandlers {
  near: (entry: IntersectionObserverEntry) => void;
  seen: (entry: IntersectionObserverEntry) => void;
}

let nearObserver: IntersectionObserver | null = null;
let seenObserver: IntersectionObserver | null = null;
const clipHandlers = new Map<Element, ClipHandlers>();

function observeClip(el: Element, handlers: ClipHandlers): () => void {
  if (!nearObserver || !seenObserver) {
    const dispatch = (key: keyof ClipHandlers) => (entries: IntersectionObserverEntry[]) =>
      entries.forEach((entry) => clipHandlers.get(entry.target)?.[key](entry));
    nearObserver = new IntersectionObserver(dispatch('near'), { rootMargin: CLIP_ROOT_MARGIN });
    seenObserver = new IntersectionObserver(dispatch('seen'), { threshold: CLIP_SEEN_THRESHOLDS });
  }
  clipHandlers.set(el, handlers);
  nearObserver.observe(el);
  seenObserver.observe(el);

  return () => {
    clipHandlers.delete(el);
    nearObserver?.unobserve(el);
    seenObserver?.unobserve(el);
  };
}

// Set on a clip tile whose autoplay the browser refused, to show the play glyph.
const AUTOPLAY_REFUSED_ATTR = 'data-autoplay-refused';

const prefersReducedMotion = () =>
  typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

// The CSS width to pick a clip's tier for. The tile's own width is not enough: until its
// lazy poster has loaded, the poster <img> has no size (width:auto beats the width/height
// attributes), so a desktop tile sits at its 200px min-width and a full-row 16:9 clip got
// the 400px file for good. Its height is the fixed 50vh from the start, so height times the
// clip's aspect is the width it will have once the poster arrives, capped at the row. On a
// phone the tile is already full width and its height is what is missing, so the measured
// width wins there.
function clipTileWidth(tile: HTMLElement, clip: ClipMeta): number {
  const { width, height } = tile.getBoundingClientRect();
  const row = tile.parentElement?.clientWidth ?? Infinity;
  return Math.max(width, Math.min((height * clip.width) / clip.height, row));
}

interface IClipTileProps {
  index: number,
  year: string,
  clip: ClipMeta,
  eager: boolean,
  onClick: () => void,
}

function ClipTile({ index, year, clip, eager, onClick }: IClipTileProps) {
  const tileRef = useRef<HTMLSpanElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const tile = tileRef.current;
    const video = videoRef.current;
    if (!tile || !video) return;

    // The tier is picked once, against the tile as it is actually laid out, and kept: a
    // later resize is not worth a second download of the same clip. Reduced motion fetches
    // no MP4 at all: the poster stays, with a play glyph, and a click opens the lightbox as
    // it does for any tile.
    const load = () => {
      if (prefersReducedMotion() || video.getAttribute('src')) return;
      const tier = clipTierFor(clip, clipTileWidth(tile, clip), window.devicePixelRatio);
      // The element is preload="none" so that nothing loads before this; now it should. Set
      // before the src, never after: changing it once WebKit has started loading made it
      // pause the clip and abort the play() that `seen` had just made, at random.
      video.preload = 'auto';
      video.src = clipUrl(year, clip, tier);
    };

    // Whether the tile is on screen, as `seen` last reported it. Kept so a clip can be
    // restarted without waiting for the observer, which only fires when that changes.
    let onScreen = false;

    // A refusal that is not about timing -- Safari in Low Power Mode refuses every muted
    // autoplay, as iOS does -- leaves the poster up, and the play glyph then marks the tile
    // as a clip, as it does under reduced motion.
    const play = () => {
      // Set as a property, not only the JSX attribute: React does not reliably reflect
      // `muted` onto a server-rendered <video>, and browsers refuse to autoplay one that
      // is not muted.
      video.muted = true;
      video.play().then(
        () => tile.removeAttribute(AUTOPLAY_REFUSED_ATTR),
        (error: unknown) => {
          if (error instanceof DOMException && error.name === 'NotAllowedError') {
            tile.setAttribute(AUTOPLAY_REFUSED_ATTR, '');
          }
        }
      );
    };

    // Safari pauses every video when the tab or window is hidden and does not restart them
    // when it comes back. Nothing about the tile's intersection changes, so without this the
    // clips on screen stay paused after a tab switch.
    const resume = () => {
      if (document.visibilityState === 'visible' && onScreen && video.paused && video.getAttribute('src')) play();
    };
    document.addEventListener('visibilitychange', resume);

    const unobserve = observeClip(tile, {
      near: (entry) => {
        if (entry.isIntersecting) load();
      },
      seen: (entry) => {
        onScreen = entry.isIntersecting;
        if (!onScreen) {
          video.pause();
          return;
        }
        if (prefersReducedMotion()) return;
        // Usually done already by `near`, but a tile can arrive faster than that fires.
        load();
        play();
      },
    });

    return () => {
      unobserve();
      document.removeEventListener('visibilitychange', resume);
    };
  }, [clip, year]);

  return (
    <ClipWrapper
      ref={tileRef}
      id={photoDomId(index)}
      onClick={onClick}
      style={{ cursor: 'pointer' }}
      {...{ [PHOTO_INDEX_ATTR]: index }}
    >
      <FlexImage
        src={posterFallback(year, clip)}
        srcSet={posterSrcSet(year, clip)}
        sizes={sizesFor(clip)}
        width={clip.width}
        height={clip.height}
        alt=""
        loading={eager ? 'eager' : 'lazy'}
        fetchPriority={eager ? 'high' : 'auto'}
      />
      <ClipVideo ref={videoRef} muted loop playsInline preload="none" aria-hidden="true" />
      <PlayGlyph aria-hidden="true">▶</PlayGlyph>
    </ClipWrapper>
  );
}

const GridWrapper = styled.div`
  display: flex;
  flex-wrap: wrap;
  width: 100%;
  flex-direction: row;

  @media (max-width: 768px) {
      flex-direction: column;
      width: 100vw;
  }
  /* &:last-child {
    flex-grow: 1;
  } */
`;

const ItemWrapper = styled.span`
  height: 50vh;
  flex-grow: 1;
  margin: 6px;
  /* Offsets the jump target so a scrolled-to photo doesn't sit under the sticky header. */
  scroll-margin-top: 80px;
  /* A tile whose photo hasn't loaded has no intrinsic width, so without a floor the
     timeline rail's jump lands hundreds of collapsed tiles in one row -- they end up with
     no area, the browser never lazy-loads them, and they never gain a width. Reserving a
     minimum breaks that deadlock. Loaded photos are wider than this at 50vh, so it has no
     effect on the justified layout. */
  min-width: 200px;

  @media (max-width: 768px) {
    width: 100%;
    height: auto;
    margin: 2px;
  }
`;

// The poster sets the tile's size, so the video only has to cover it.
const ClipWrapper = styled(ItemWrapper)`
  position: relative;
`;

const ClipVideo = styled.video`
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  /* Until it has a frame to show, a <video> paints nothing and the poster shows through. */
  background: transparent;
  pointer-events: none;

  @media (prefers-reduced-motion: reduce) {
    display: none;
  }
`;

// Only shown when the clip will not play by itself.
const PlayGlyph = styled.span`
  display: none;
  position: absolute;
  left: 50%;
  top: 50%;
  transform: translate(-50%, -50%);
  width: 48px;
  height: 48px;
  border-radius: 50%;
  background: rgba(0, 0, 0, 0.55);
  color: #fff;
  font-size: 20px;
  line-height: 48px;
  text-align: center;
  text-indent: 3px;
  pointer-events: none;

  @media (prefers-reduced-motion: reduce) {
    display: block;
  }

  [data-autoplay-refused] > & {
    display: block;
  }
`;

// display:contents keeps <picture> out of the layout entirely, so the <img> inside it still
// sizes against ItemWrapper. Without it the picture box becomes the img's containing block,
// min-width:100% resolves against a shrink-to-fit inline box, and the justified grid
// collapses.
const Picture = styled.picture`
  display: contents;
`;

const tileMedia = css`
  /* The width/height attributes are presentational hints: without these two lines the
     browser lays the tile out at the photo's full intrinsic width (5788px for a 24MP
     original) and one photo fills the row. Overriding them back to auto keeps max-height
     as the constraint, while the attributes still supply the aspect ratio -- which is what
     reserves the tile's space before the image has loaded. */
  width: auto;
  height: auto;
  max-height: 100%;
  min-width: 100%;
  object-fit: cover;
  vertical-align: bottom;

  @media (max-width: 768px) {
    width: 100%;
    height: auto;
  }
`;

const FlexImage = styled.img`
  ${tileMedia}
`;

const FlexVideo = styled.video`
  ${tileMedia}
`;

// const ImageGrid = styled.div`
//     display: grid;
//     grid-gap: 5px;
//     grid-template-columns: repeat(auto-fill, minmax(200px, 1fr));
//     /* grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); */

//     /* grid-template-columns: repeat(4, 1fr); */
// `;

// const GridImage = styled.div`
//     background-position: center center;
//     background-repeat: no-repeat;
//     background-size: cover;
//     height: 200px;
// `;
