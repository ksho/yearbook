import '../styles/Home.module.css'

import { useEffect, useRef, useState } from 'react';
import styled, { css, keyframes } from 'styled-components';

import { ThemeProvider } from 'styled-components';
import { lightTheme, darkTheme, GlobalStyles, THEMES } from '../ThemeConfig';
import Link from 'next/link';
import { Header, LightSwitch, MainContent, MainContentWrapper, TopBar } from '../components/SharedComponents';
import { assetUrl } from '../AssetConfig';
import { Descriptions } from '../lib/descriptions';
import { fileName, listAlbum, loadDescriptions, spreadSample } from '../lib/photos';
import { thumbUrl } from '../lib/responsive';

// The years on the page, newest first. Only the numbers: everything in this file ends up in a
// public JavaScript bundle, so the words come from loadDescriptions() at request time.
const YEARS = [2025, 2024, 2023, 2022, 2021, 2020, 2019, 2018, 2017, 2016, 2015, 2014, 2013, 2012, 2011];

// Two ways to preview a year in the same footprint: one row of readable thumbnails, or three
// rows of small ones holding roughly nine times as many shots. Switched from the header.
const STRIP_COUNT = 8;
const GRID_COUNT = 72;

interface IYearPreview {
  // Keys spread across the year, each linking into the album at that photo. Two samples
  // because the grid holds an order of magnitude more shots in the same space.
  strip: string[],
  grid: string[],
  // How much is in the year, for the "open" link under its description. Both are 0 when
  // the listing failed, and the link then leaves the counts out.
  photos: number,
  clips: number,
}

interface IHomeProps {
  previews: Record<string, IYearPreview>,
  descriptions: Descriptions,
}

// Pulls a handful of thumbnails per year so the index reads as a contact sheet instead of
// a wall of text. listAlbum() caches per year, so this only hits S3 once every few minutes.
export async function getServerSideProps() {
  const words = loadDescriptions();

  const entries = await Promise.all(
    YEARS.map(async (album) => {
      const year = String(album);

      try {
        // Stills only. A clip has no small size -- it is one animated file, 5-8 MB on
        // average and up to 16 MB -- so a single one sampled into the grid would outweigh
        // the other 71 tiles several times over, all to play in a 34px square.
        const all = await listAlbum(year);
        const keys = all.filter((key) => !key.includes('/video/'));
        return [
          year,
          {
            strip: spreadSample(keys, STRIP_COUNT),
            grid: spreadSample(keys, GRID_COUNT),
            photos: keys.length,
            clips: all.length - keys.length,
          },
        ] as const;
      } catch {
        // A year that fails to list just renders without its strip -- the descriptions,
        // which are the point of this page, still come through.
        return [year, { strip: [], grid: [], photos: 0, clips: 0 }] as const;
      }
    })
  );

  // Only the years on the page, so next year's words can sit in the file before it launches.
  const byYear = await words;
  const descriptions = Object.fromEntries(YEARS.map((year) => [year, byYear[year] ?? []]));

  return { props: { previews: Object.fromEntries(entries), descriptions } };
}

const LAYOUTS = {
  STRIP: 'strip',
  GRID: 'grid',
} as const;

type PreviewLayout = (typeof LAYOUTS)[keyof typeof LAYOUTS];

// Matches the light switch next to it, which shows the icon of the mode you are in.
const LAYOUT_ICONS = {
  [LAYOUTS.STRIP]: '🎞️',
  [LAYOUTS.GRID]: '🏁',
};

// Intrinsic sizes for the <img> tags. CSS sizes the tiles for real -- these are so the
// browser knows the shape before the photo lands, and so an unstyled render degrades to
// small images rather than full-bleed ones.
const TILE_SIZES = {
  [LAYOUTS.STRIP]: { width: 100, height: 72 },
  [LAYOUTS.GRID]: { width: 34, height: 24 },
};

interface ITileProps {
  href: string,
  src: string,
  // Where to go if `src` fails. The grid asks for the 120px tier, which a year only has once
  // it has been regenerated and re-uploaded; until then the 200px file is always there.
  fallbackSrc?: string,
  label: string,
  layout: PreviewLayout,
  // Staggers the shimmer across the row so it reads as a sweep rather than one flat pulse.
  index: number,
}

// A single preview thumbnail. Shimmers in place until its photo paints over it -- a year's
// worth of grid tiles is ~70 lazy requests, so they arrive in a trickle rather than at once.
function PreviewTile({ href, src, fallbackSrc, label, layout, index }: ITileProps) {
  const [loaded, setLoaded] = useState(false);
  const [currentSrc, setCurrentSrc] = useState(src);
  const imgRef = useRef<HTMLImageElement>(null);
  const size = TILE_SIZES[layout];

  // A photo that 404s should stop shimmering too -- it is done, just empty. Unless there is
  // a fallback left to try, in which case try it.
  const onError = () => {
    if (fallbackSrc && currentSrc !== fallbackSrc) setCurrentSrc(fallbackSrc);
    else setLoaded(true);
  };

  // A cached photo -- or one the server-rendered markup finished fetching before React
  // hydrated -- has already fired its load event by the time onLoad is attached, and would
  // otherwise shimmer forever underneath a perfectly good picture. `complete` is also true
  // for one that already failed, which is told apart by having no pixels.
  useEffect(() => {
    const img = imgRef.current;
    if (!img?.complete) return;
    if (img.naturalWidth > 0) setLoaded(true);
    else onError();
    // Mount only: this is catching events that fired before hydration, nothing later.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <Tile
      href={href}
      aria-label={label}
      data-loading={loaded ? undefined : true}
      style={{ animationDelay: `${(index % 12) * -0.18}s` }}
    >
      <Thumb
        ref={imgRef}
        src={currentSrc}
        width={size.width}
        height={size.height}
        loading="lazy"
        alt=""
        onLoad={() => setLoaded(true)}
        onError={onError}
      />
    </Tile>
  );
}

const plural = (n: number, word: string) => `${n.toLocaleString('en-US')} ${word}${n === 1 ? '' : 's'}`;

// "412 photos · 4 clips", or nothing for a year whose listing failed.
const yearCounts = (preview?: IYearPreview) =>
  [
    preview?.photos ? plural(preview.photos, 'photo') : '',
    preview?.clips ? plural(preview.clips, 'clip') : '',
  ].filter(Boolean).join(' · ');

// A year's contact sheet. Marks itself while it is on or near the screen, which is the only
// time its unloaded tiles shimmer. The photos are lazy, so every year below the fold stays
// unloaded until it is scrolled to: hundreds of tiles that used to animate their background
// the whole time, off screen. That animation cannot run on the compositor, so it kept the
// main thread about half busy on an idle page and every hover on the page answered late.
function Preview({ layout, children }: { layout: PreviewLayout, children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);

  useEffect(() => {
    const box = ref.current;
    if (!box) return;
    const observer = new IntersectionObserver(
      ([entry]) => setNear(entry.isIntersecting),
      { rootMargin: '200px' }
    );
    observer.observe(box);
    return () => observer.disconnect();
  }, []);

  const Box = layout === LAYOUTS.GRID ? PreviewGrid : PreviewStrip;
  return <Box ref={ref} data-near={near || undefined}>{children}</Box>;
}

const photoSlug = (key: string) => fileName(key).replace(/\.[^.]+$/, '');

function Home({ previews, descriptions }: IHomeProps) {
  const [theme, setTheme] = useState(THEMES.DARK.name);
  const [layout, setLayout] = useState<PreviewLayout>(LAYOUTS.GRID);

  const toggleTheme = () => {
    setTheme(theme == THEMES.LIGHT.name ? THEMES.DARK.name : THEMES.LIGHT.name);
  }

  const toggleLayout = () => {
    setLayout(layout === LAYOUTS.STRIP ? LAYOUTS.GRID : LAYOUTS.STRIP);
  }

  const activeTheme = theme == THEMES.LIGHT.name ? lightTheme : darkTheme

  return (
    <ThemeProvider theme={activeTheme}>
      <GlobalStyles />
      <TopBar></TopBar>
      <MainContentWrapper id='page-main-grid'>
        <MainContent>
          <Header>
            <h1 style={{ margin: '6px'}}>yearbooks</h1>
            <HeaderActions>
              {/* Not prefetched: most visits never press it. */}
              <ReplayLink
                href="/enter?replay=1"
                prefetch={false}
                title="Watch the ball drop again"
                aria-label="Watch the ball drop again"
              >
                🎆
              </ReplayLink>
              <LayoutSwitch
                onClick={toggleLayout}
                type="button"
                title={layout === LAYOUTS.GRID ? 'Switch to filmstrip previews' : 'Switch to grid previews'}
              >
                {LAYOUT_ICONS[layout]}
              </LayoutSwitch>
              <LightSwitch onClick={toggleTheme}>{activeTheme.icon}</LightSwitch>
            </HeaderActions>
          </Header>
          <div style={{ margin: '6px'}}>
            {YEARS.map((year) => {
              const preview = previews?.[String(year)];
              const counts = yearCounts(preview);

              return (
                <div key={year} style={{letterSpacing: '0.03em', lineHeight: '1.5em'}}>
                  <YearRow>
                    <YearHeader>
                      <Link href={`/album/${year}/`}>
                        {year}
                        <YearArrow aria-hidden="true">→</YearArrow>
                      </Link>
                    </YearHeader>
                    {preview && preview[layout].length > 0 && (
                      <Preview layout={layout}>
                        {preview[layout].map((key, index) => (
                          <PreviewTile
                            // Includes the layout so switching remounts the tile: the two
                            // layouts ask for different sizes of the same photo, and a
                            // reused tile would keep the src it started with.
                            key={`${layout}:${key}`}
                            index={index}
                            layout={layout}
                            // The strip's 100x72 tiles want the 200px file on a retina
                            // screen; the grid's 34x24 ones only need the thumb tier.
                            src={(layout === LAYOUTS.GRID && thumbUrl(key)) || assetUrl(key)}
                            fallbackSrc={assetUrl(key)}
                            href={`/album/${year}/#photo=${encodeURIComponent(photoSlug(key))}`}
                            label={`Open ${year} at this photo`}
                          />
                        ))}
                      </Preview>
                    )}
                  </YearRow>
                  <div style={{ paddingLeft: '12px'}}>
                    {(descriptions?.[year] ?? []).map((para, index) =>
                      <div key={index}>
                        {para}
                        <br/><br/>
                      </div>
                    )}
                    <OpenLink href={`/album/${year}/`}>
                      open {year}
                      {counts && <OpenCounts> · {counts}</OpenCounts>}
                      <OpenArrow aria-hidden="true">→</OpenArrow>
                    </OpenLink>
                  </div>
                </div>
              )
            })}
          </div>
        </MainContent>
      </MainContentWrapper>
    </ThemeProvider>
  );
}

/* Puts the year and its contact sheet on one line, so the strip reads as a caption to the
   year rather than a band across the page. Stacks back to two rows on a phone, where there
   isn't room for both. */
const YearRow = styled.div`
    display: flex;
    align-items: center;
    gap: 18px;
    margin: 24px 0 10px 0;

    @media (max-width: 768px) {
      flex-direction: column;
      align-items: flex-start;
      gap: 6px;
    }
`;

const HeaderActions = styled.div`
    display: flex;
    align-items: center;
`;

/* Sits beside the light switch and reads the same way: the icon shows the mode you are in. */
const LayoutSwitch = styled.button`
    background: none;
    border: none;
    padding: 0;
    color: inherit;
    cursor: pointer;
    font-size: 30px;
    line-height: 1;
    margin: 6px;
`;

/* Plays the passphrase page's ball drop again, then comes back here. */
const ReplayLink = styled(Link)`
    font-size: 30px;
    line-height: 1;
    margin: 6px;
    text-decoration: none;
`;

/* Silver and gold, kept faint -- it should read as a placeholder catching the light, not as
   content. The gradient is three times the tile width and slides across it. */
const shimmer = keyframes`
    from { background-position: 200% 0; }
    to { background-position: -100% 0; }
`;

const Tile = styled(Link)`
    display: block;
    min-width: 0;
    border-radius: 2px;
    overflow: hidden;

    /* Still waiting on its photo. A data attribute, not a style prop: the rule below has to
       name this tile from its parent, and styled-components turns a non-leading & into the
       class every tile shares, loaded or not. */
    &[data-loading] {
      background-image: linear-gradient(
        100deg,
        rgba(192, 192, 192, 0.06) 20%,
        rgba(212, 175, 55, 0.16) 38%,
        rgba(229, 228, 226, 0.22) 50%,
        rgba(212, 175, 55, 0.16) 62%,
        rgba(192, 192, 192, 0.06) 80%
      );
      background-size: 300% 100%;
    }

    /* Only while its year is on or near the screen -- see Preview. Elsewhere the gradient
       sits still, which costs nothing. */
    [data-near] > &[data-loading] {
      animation: ${shimmer} 2.2s linear infinite;
    }

    /* Respect a reduced-motion preference -- the placeholder still reads without the sweep. */
    @media (prefers-reduced-motion: reduce) {
      animation: none !important;
    }
`;

const YearHeader = styled.h2`
    text-decoration: none;
    /* text-shadow: 3px -3px #3058c5, 5px -5px #d5b6c5; */
    text-shadow: 3px -3px #3058c5;
    font-weight: 900;
    letter-spacing: 4px;
    padding-left: 2px;
    margin: 0;
    /* Keeps the year at full width while the strip absorbs the leftover space. */
    flex-shrink: 0;

    a:focus-visible {
      outline: 2px solid ${({ theme }) => theme.accent};
      outline-offset: 4px;
      border-radius: 2px;
    }

    a:focus-visible span {
      opacity: 1;
      transform: translateX(5px);
    }

    /* Only the link itself -- the year and its arrow -- reacts to the pointer. The whole row
       used to, which lit up blank space that a click does nothing on. Only where there is a
       real pointer: on a phone a tap would leave the arrow stuck in its hover state. */
    @media (hover: hover) {
      a:hover span {
        opacity: 1;
        transform: translateX(5px);
      }
    }
`;

/* Says the year goes somewhere. Always visible, since a phone has no hover to reveal it;
   hovering the year only brightens and nudges it. Lighter than the year and without its
   shadow, so it reads as a pointer and not as a fifth character. */
const YearArrow = styled.span`
    display: inline-block;
    margin-left: 6px;
    font-weight: 400;
    letter-spacing: 0;
    text-shadow: none;
    opacity: 0.5;
    transition: opacity 0.2s ease, transform 0.2s ease;

    @media (prefers-reduced-motion: reduce) {
      transition: opacity 0.2s ease;
      transform: none !important;
    }
`;

/* The way in for someone who has just read the description: the one place the page says in
   words what a click does. */
const OpenLink = styled(Link)`
    display: inline-block;
    margin-bottom: 14px;
    /* A phone's tap target, without changing how the line sits. */
    padding: 6px 0;
    color: ${({ theme }) => theme.accent};
    font-weight: 700;
    font-style: italic;

    &:hover,
    &:focus-visible {
      text-decoration: underline;
      text-underline-offset: 4px;
    }

    &:hover span:last-child,
    &:focus-visible span:last-child {
      transform: translateX(4px);
    }
`;

const OpenCounts = styled.span`
    font-weight: 400;
`;

const OpenArrow = styled.span`
    display: inline-block;
    margin-left: 6px;
    transition: transform 0.2s ease;

    @media (prefers-reduced-motion: reduce) {
      transition: none;
      transform: none !important;
    }
`;

/* Shared by both preview treatments: sized to its contents and pushed to the right edge, so
   the previews line up against the right margin while the years stay left. min-width: 0 with
   a shrinkable basis is what lets overflow-x kick in when the thumbnails outgrow the space
   left beside the year -- otherwise the preview claims its full content width and shoves the
   year off the page. (justify-content: flex-end would right-align them too, but it puts the
   overflow off the left edge where it can't be scrolled back to.) */
const rightAlignedScroller = css`
    flex: 0 1 auto;
    min-width: 0;
    margin-left: auto;
    overflow-x: auto;

    /* Still scrollable by wheel/trackpad/touch -- just without the bar, which was costing a
       few pixels of height and reading as chrome on what should look like a strip of film. */
    scrollbar-width: none;
    -ms-overflow-style: none;
    &::-webkit-scrollbar {
      display: none;
    }

    @media (max-width: 768px) {
      margin-left: 12px;
      /* The row becomes a column here, and its align-items: flex-start sizes children to
         their content on the cross axis -- so the previews claimed their full ~720px and ran
         off the side of the phone, with overflow-x never given a constraint to act on.
         Stretching to the column's width supplies one. */
      align-self: stretch;
      max-width: 100%;
    }
`;

/* The containers own the tile geometry -- a tile has to hold its size before its photo
   arrives, or there'd be nothing for the placeholder shimmer to fill. */
const PreviewStrip = styled.div`
    display: flex;
    gap: 4px;
    ${rightAlignedScroller}

    & > a {
      flex: 0 0 auto;
      width: 100px;
      height: 72px;
    }

    @media (max-width: 768px) {
      & > a {
        width: 84px;
        height: 60px;
      }
    }
`;

/* The micro grid: same footprint as the filmstrip, but three rows of much smaller shots, so
   a year reads as a mosaic of ~70 moments instead of 8 legible ones. Columns flow left to
   right, so time still runs across the page; each column is three consecutive shots. */
const PreviewGrid = styled.div`
    display: grid;
    grid-template-rows: repeat(3, 24px);
    grid-auto-flow: column;
    grid-auto-columns: 34px;
    gap: 2px;
    ${rightAlignedScroller}

    @media (max-width: 768px) {
      grid-template-rows: repeat(3, 20px);
      grid-auto-columns: 28px;
    }
`;

/* Fills whichever tile it lands in. The layouts load different sizes, but the same rules. */
const Thumb = styled.img`
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
    opacity: 0.82;
    transition: opacity 0.2s ease;

    &:hover {
      opacity: 1;
    }
`;

export default Home
