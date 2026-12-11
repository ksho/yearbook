import React, { Component } from 'react';

import styled, { css } from 'styled-components';
import { assetUrl } from '../AssetConfig';
import { justifyRows, JustifiedRow } from '../lib/justify';
import { gridWidthFor, Viewport } from '../lib/viewport';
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

// A clip whose header could not be read server-side (see loadClipAspects) is laid out at
// this guess until the file loads and noteAspect() supplies the real shape.
const UNKNOWN_ASPECT = 4 / 3;

// Each tile's margin on every side. Two of them sit between neighbouring photos, and the
// row-break calculation has to account for that space.
const TILE_MARGIN = 6;

// How far past the target height a row may stretch. The row breaks are chosen so this is
// almost never reached; it only stops a row with no better option -- an album of a single
// portrait -- from blowing up to the full width. Such a row is centred instead.
const MAX_ROW_GROWTH = 1.5;

// The server cannot measure the grid. The first render -- the server-rendered HTML and the
// hydration that has to match it -- breaks rows for the window size the browser recorded on
// its last page view (lib/viewport.ts), or failing that for a typical laptop. Rows fill their
// width exactly whatever the guess, because the CSS sizes the tiles within a row; a wrong
// guess only means the breaks change once the real measurement arrives after hydration.
const DEFAULT_VIEWPORT: Viewport = { width: 1440, height: 900 };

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
  // Clip aspect ratios read from their headers on the server, keyed by S3 key.
  clipAspects?: Record<string, number>,
  viewport?: Viewport | null,
}

interface IOwnState {
  imageSizeMed: string,
  // How many items have been revealed. Whole rows are rendered, so the last one shown can
  // run a few items past this.
  offset: number,
  // Clip aspect ratios: the server's, plus any measured in the browser for a clip the
  // server could not read.
  clipAspects: Record<string, number>,
  gridWidth: number,
  viewportHeight: number,
  // False until the grid has been measured in the browser. Until then `sizes` comes from
  // the vh estimate in lib/responsive.ts, since no tile's pixel width is known.
  measured: boolean,
  intervalId?: ReturnType<typeof setInterval>,
}

export default class AlbumContent extends Component<IOwnProps, IOwnState> {
  private visibleIndex = -1;
  private scanQueued = false;
  private gridRef = React.createRef<HTMLDivElement>();
  private resizeObserver?: ResizeObserver;
  private layoutCache?: { inputs: unknown[], rows: JustifiedRow[] };

  constructor (props: IOwnProps) {
    super(props);
    const { year, clipAspects } = props;
    const viewport = props.viewport ?? DEFAULT_VIEWPORT;
    // Seed the first batch here rather than in componentDidMount so it is present in the
    // server-rendered HTML -- otherwise the markup ships with no <img> tags at all and the
    // browser's preload scanner can't start fetching until the bundle has hydrated.
    this.state = {
      imageSizeMed: ['2025', '2024', '2023', '2013', '2012', '2011'].includes(year) ? IMAGE_SIZES.MEDIUM : IMAGE_SIZES.MEDIUM_OLD,
      offset: BATCH_SIZE,
      clipAspects: clipAspects ?? {},
      gridWidth: gridWidthFor(viewport),
      viewportHeight: viewport.height,
      measured: false,
      intervalId: undefined,
    }
  }

  componentDidMount() {
    document.addEventListener('scroll', this.onScroll, { passive: true });

    const intervalId = setInterval(this.trackScrolling, 500);
    this.setState({ intervalId: intervalId });

    // The grid's width can change without the window resizing -- a scrollbar appearing once
    // the page grows, say -- so watch the element itself. The window listener covers height,
    // which sets the target row height and which the grid's width never reflects.
    this.measure();
    if (this.gridRef.current && typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(this.measure);
      this.resizeObserver.observe(this.gridRef.current);
    }
    window.addEventListener('resize', this.measure);

    // Highlight the month you land on, before any scrolling happens.
    this.scanVisible();
  }

  componentWillUnmount() {
    const { intervalId } = this.state;

    document.removeEventListener('scroll', this.onScroll);
    window.removeEventListener('resize', this.measure);
    this.resizeObserver?.disconnect();

    // Use intervalId from the state to clear the interval
    if (intervalId) {
      clearInterval(intervalId);
    }
  }

  measure = () => {
    const grid = this.gridRef.current;
    if (!grid) return;

    const gridWidth = grid.clientWidth;
    const viewportHeight = window.innerHeight;
    const { measured, gridWidth: oldWidth, viewportHeight: oldHeight } = this.state;

    if (measured && gridWidth === oldWidth && viewportHeight === oldHeight) return;
    this.setState({ gridWidth, viewportHeight, measured: true });
  };

  getImageUrlBySize(path: string, size: string) {
    // Experimenting with future full video support
    // if (size === '3000px' && path.indexOf('.gif') > 0) {
    //   return assetUrl(path.replace('.gif', '.mov'));
    // } else {
    //   return assetUrl(path.replace('200px', size));
    // }

    return assetUrl(path.replace(IMAGE_SIZES.SMALL, size));
  }

  // Records the real shape of a clip the server could not measure. Called from onLoad, and
  // from the ref for a file that finished loading before hydration, whose load event React
  // never sees.
  noteAspect = (key: string, img: HTMLImageElement | null) => {
    if (!img || !img.naturalWidth || !img.naturalHeight) return;

    const aspect = img.naturalWidth / img.naturalHeight;
    if (Math.abs((this.state.clipAspects[key] ?? 0) - aspect) < 0.01) return;

    this.setState((state) => ({ clipAspects: { ...state.clipAspects, [key]: aspect } }));
  };

  aspectOf(key: string): number {
    const meta = this.props.photos?.[photoSlug(key)];
    if (meta) return meta.width / meta.height;
    return this.state.clipAspects[key] ?? UNKNOWN_ASPECT;
  }

  // The row breaks for the whole album, not just the revealed part, so revealing another
  // batch never moves a row already on screen. Recomputed only when an input changes.
  rows(): JustifiedRow[] {
    const { items, photos } = this.props;
    const { clipAspects, gridWidth, viewportHeight } = this.state;
    const inputs = [items, photos, clipAspects, gridWidth, viewportHeight];

    const cached = this.layoutCache;
    if (cached && cached.inputs.every((input, i) => input === inputs[i])) return cached.rows;

    const rows = justifyRows(
      items.map((key) => this.aspectOf(key)),
      gridWidth,
      viewportHeight * (DESKTOP_TILE_VH / 100),
      { gap: TILE_MARGIN * 2, maxGrowth: MAX_ROW_GROWTH }
    );

    this.layoutCache = { inputs, rows };
    return rows;
  }

  isBottom(el: HTMLElement) {
    // 1000px from the bottom
    return el.getBoundingClientRect().bottom <= window.innerHeight + 1500;
  }

  // Renders every batch up to and including `index`, then runs `done` once those tiles are
  // actually in the DOM. The timeline rail uses this to reach a month far down the album
  // that lazy loading hasn't gotten to yet.
  revealThrough = (index: number, done?: () => void) => {
    const { items } = this.props;
    const { offset } = this.state;

    if (index < offset) {
      done?.();
      return;
    }

    // Round up to a whole batch past the target so the jump lands mid-run rather than
    // right at the loading edge.
    const newOffset = Math.min(items.length, (Math.floor(index / BATCH_SIZE) + 2) * BATCH_SIZE);

    this.setState({ offset: newOffset }, done);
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
    const { items } = this.props;
    const { offset } = this.state;

    const wrappedElement = document.getElementById('page-main-grid');
    if (wrappedElement && this.isBottom(wrappedElement) && (items.length > offset)) {
      // Rudimentary lazy loading.
      this.setState({ offset: offset + BATCH_SIZE });
    }
  };

  tile = (p: string, index: number, row: JustifiedRow) => {
    const { imageSizeMed, measured } = this.state;
    const { onImageClick, year, photos, avifMinWidth } = this.props;

    const meta = photos?.[photoSlug(p)];
    const aspect = this.aspectOf(p);
    const eager = index < EAGER_COUNT;

    const shared = {
      onClick: () => onImageClick(index),
      style: { cursor: 'pointer' },
      loading: (eager ? 'eager' : 'lazy') as 'eager' | 'lazy',
      fetchPriority: (eager ? 'high' : 'auto') as 'high' | 'auto',
    };

    const wrapperProps = {
      id: photoDomId(index),
      style: tileStyle(aspect),
      [PHOTO_INDEX_ATTR]: index,
    };

    // No manifest entry: one of the clips, which still live under {year}/video/webp and
    // never entered the tiers. A single <img> at one size.
    if (!meta) {
      return (
        <ItemWrapper key={index} {...wrapperProps}>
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

    // Once the grid has been measured every tile's width is known to the pixel, which beats
    // the vh estimate -- that has to allow for rows anywhere from short to stretched.
    const sizes = measured
      ? `(max-width: 768px) 100vw, ${Math.ceil(aspect * row.height)}px`
      : sizesFor(meta);
    const avif = srcSetFor(year, meta, 'avif', avifMinWidth ?? null);
    const webp = srcSetFor(year, meta, 'webp', avifMinWidth ?? null);

    return (
      <ItemWrapper key={index} {...wrapperProps}>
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
  };

  render() {
    const { items } = this.props;
    const { offset } = this.state;

    return (
      <GridWrapper ref={this.gridRef}>
        {this.rows()
          .filter((row) => row.start < offset)
          .map((row) => (
            <Row key={row.start} $ragged={row.ragged}>
              {items.slice(row.start, row.end).map((p, i) => this.tile(p, row.start + i, row))}
            </Row>
          ))}
      </GridWrapper>
    )
  }
}

const GridWrapper = styled.div`
  width: 100%;

  @media (max-width: 768px) {
    width: 100vw;
  }
`;

const ItemWrapper = styled.span`
  flex: var(--ar) 1 0;
  min-width: 0;
  /* Only reached by a row with no better break than one it cannot fill; see MAX_ROW_GROWTH. */
  max-width: calc(var(--ar) * ${DESKTOP_TILE_VH * MAX_ROW_GROWTH}vh);
  margin: ${TILE_MARGIN}px;
  /* Offsets the jump target so a scrolled-to photo doesn't sit under the sticky header. */
  scroll-margin-top: 80px;

  @media (max-width: 768px) {
    display: block;
    max-width: none;
    margin: 2px;
  }
`;

// One justified row. Which photos share it comes from lib/justify.ts; the sizing within it
// is all CSS. Each tile's flex-grow is its aspect ratio from a zero basis, so the row's width
// is shared out in proportion to aspect ratio: every tile gets the same height, the row fills
// its width exactly, and nothing is cropped.
//
// The album's last row is the exception when it is short: its tiles sit at the target
// height, left-aligned, rather than being stretched to fill.
const Row = styled.div<{ $ragged: boolean }>`
  display: flex;
  justify-content: center;

  ${(props) =>
    props.$ragged &&
    css`
      justify-content: flex-start;

      & > ${ItemWrapper} {
        flex: 0 1 calc(var(--ar) * ${DESKTOP_TILE_VH}vh);
      }
    `}

  @media (max-width: 768px) {
    display: block;
  }
`;

// display:contents keeps <picture> out of the layout entirely, so the <img> inside it sizes
// against ItemWrapper directly.
const Picture = styled.picture`
  display: contents;
`;

// The tile decides the width; the image takes it and derives its height from --ar. That
// gives the box its final size before the photo arrives, so rows never move as images land.
// object-fit only matters for a clip whose real shape is not known yet.
const FlexImage = styled.img`
  display: block;
  width: 100%;
  height: auto;
  aspect-ratio: var(--ar);
  object-fit: cover;
`;
