import React, { Component } from 'react';

import styled from 'styled-components';
import { assetUrl } from '../AssetConfig';
import {
  DESKTOP_TILE_VH,
  fallbackSrc,
  PhotoIndex,
  photoSlug,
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

// Clips have no manifest entry, so their shape is unknown until the file loads. This is
// the guess the tile is laid out with until then; noteAspect() replaces it with the real one.
const UNKNOWN_ASPECT = 4 / 3;

// How far a tile may grow past its target size to fill out a row. Every tile in a row grows
// by the same factor, so they keep one shared height; this caps that factor. A row that
// would need more -- in practice one photo stranded because the next one is too wide to sit
// beside it -- stops at the cap and leaves space on its right rather than cropping the photo
// to a thin slice.
const MAX_ROW_GROWTH = 1.5;

// Each tile carries its aspect ratio as a CSS variable, which drives both its flex sizing
// and the image's box. See ItemWrapper.
const tileStyle = (aspect: number) => ({ '--ar': aspect.toFixed(4) }) as React.CSSProperties;

interface IOwnProps {
  items: string[],
  year: string,
  onImageClick: (index: number) => void,
  onVisibleIndexChange?: (index: number) => void,
  // Manifest entries keyed by filename-without-extension. Present only for years that have
  // been regenerated; anything missing falls back to the single-size <img> below.
  photos?: PhotoIndex,
  avifMinWidth?: number | null,
}

interface IOwnState {
  items: string[],
  imageSizeMed: string,
  imageSizeLarge: string,
  renderItems: string[],
  offset: number,
  // Real aspect ratios of the clips, keyed by S3 key, measured once each file has loaded.
  clipAspects: Record<string, number>,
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
      clipAspects: {},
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

  // Records a clip's real shape so its tile can be resized from the UNKNOWN_ASPECT guess.
  // Called from onLoad, and from the ref for a file that finished loading before hydration,
  // whose load event React never sees.
  noteAspect = (key: string, img: HTMLImageElement | null) => {
    if (!img || !img.naturalWidth || !img.naturalHeight) return;

    const aspect = img.naturalWidth / img.naturalHeight;
    if (this.state.clipAspects[key] === aspect) return;

    this.setState((state) => ({ clipAspects: { ...state.clipAspects, [key]: aspect } }));
  };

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
      const { imageSizeMed, clipAspects } = this.state;
      const { onImageClick, year, photos, avifMinWidth } = this.props;

      return imagePaths.map((p: string, index: number) => {
        const meta = photos?.[photoSlug(p)];
        const eager = index < EAGER_COUNT;

        const shared = {
          onClick: () => onImageClick(index),
          style: { cursor: 'pointer' },
          loading: (eager ? 'eager' : 'lazy') as 'eager' | 'lazy',
          fetchPriority: (eager ? 'high' : 'auto') as 'high' | 'auto',
        };

        // No manifest entry: an album year that predates the size ladder, or one of the
        // clips, which still live under {year}/video/webp and never entered the tiers.
        // A single <img> at one size, laid out at a guessed shape until it loads.
        if (!meta) {
          return (
            <ItemWrapper
              key={index}
              id={photoDomId(index)}
              style={tileStyle(clipAspects[p] ?? UNKNOWN_ASPECT)}
              {...{ [PHOTO_INDEX_ATTR]: index }}
            >
              <FlexImage
                src={this.getImageUrlBySize(p, imageSizeMed)}
                ref={(img: HTMLImageElement | null) => {
                  if (img?.complete) this.noteAspect(p, img);
                }}
                onLoad={(e: React.SyntheticEvent<HTMLImageElement>) =>
                  this.noteAspect(p, e.currentTarget)
                }
                {...shared}
              />
            </ItemWrapper>
          );
        }

        const sizes = sizesFor(meta);
        const avif = srcSetFor(year, meta, 'avif', avifMinWidth ?? null);
        const webp = srcSetFor(year, meta, 'webp', avifMinWidth ?? null);

        return (
          <ItemWrapper
            key={index}
            id={photoDomId(index)}
            style={tileStyle(meta.width / meta.height)}
            {...{ [PHOTO_INDEX_ATTR]: index }}
          >
            <Picture>
              {avif && <source type="image/avif" srcSet={avif} sizes={sizes} />}
              <FlexImage
                src={fallbackSrc(year, meta)}
                srcSet={webp ?? undefined}
                sizes={sizes}
                // Intrinsic size for the browser; the layout itself comes from --ar.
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
      </GridWrapper>
    )
  }
}



// Justified rows. Each tile's flex-basis is its width at the target row height, and its
// flex-grow is its aspect ratio, so the space left at the end of a row is shared out in
// proportion to width: every tile in the row scales by the same factor and they all end up
// the same height. Nothing is cropped. (With a flat flex-grow: 1, every tile gets the same
// number of extra pixels, which stretches a narrow portrait far more than the landscape
// beside it, and a portrait alone on a row was stretched to the full width.)
const GridWrapper = styled.div`
  display: flex;
  flex-wrap: wrap;
  width: 100%;
  flex-direction: row;
  /* Only reaches a row whose tiles all hit their growth cap: it centres the stranded photo
     instead of leaving it against the left edge. A full row has no free space to place,
     and the last row's is all taken by the filler below, so neither is affected. */
  justify-content: center;

  /* Soaks up the free space on the last row so its photos stay at the target height
     instead of stretching to fill the width. */
  &::after {
    content: '';
    flex: 1000000 1 0;
  }

  @media (max-width: 768px) {
    flex-direction: column;
    width: 100vw;

    &::after {
      display: none;
    }
  }
`;

const ItemWrapper = styled.span`
  flex: var(--ar) 1 calc(var(--ar) * ${DESKTOP_TILE_VH}vh);
  max-width: calc(var(--ar) * ${DESKTOP_TILE_VH * MAX_ROW_GROWTH}vh);
  margin: 6px;
  /* Offsets the jump target so a scrolled-to photo doesn't sit under the sticky header. */
  scroll-margin-top: 80px;

  @media (max-width: 768px) {
    flex: none;
    width: 100%;
    max-width: none;
    margin: 2px;
  }
`;

// display:contents keeps <picture> out of the layout entirely, so the <img> inside it sizes
// against ItemWrapper directly.
const Picture = styled.picture`
  display: contents;
`;

// The tile decides the width; the image takes it and derives its height from --ar. That
// gives the box its final size before the photo arrives, so rows never re-wrap as images
// land. object-fit only matters for a clip whose real shape is not known yet.
const FlexImage = styled.img`
  display: block;
  width: 100%;
  height: auto;
  aspect-ratio: var(--ar);
  object-fit: cover;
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
