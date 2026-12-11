// The browser's window size, remembered in a cookie so the server can lay out the album
// grid for the screen it is rendering for.
//
// The grid's row breaks (lib/justify.ts) depend on the grid's width and the window's
// height, and the server knows neither. Without them it has to guess, and when the guess
// is wrong the rows re-break straight after hydration: measured at a cumulative layout
// shift of 0.40 on an upright iPad. Every page records the size (see _app.tsx), so by the
// time anyone opens an album -- after the passphrase page at the very least -- the server
// usually has it.
//
// Not a secret and not used for anything else; readable from script on purpose.

export const VIEWPORT_COOKIE = 'yb_vp'

export interface Viewport {
  width: number
  height: number
}

// MainContent in components/SharedComponents.ts: 85% of the window, at most 1250px. Shared
// so the server's estimate of the grid's width cannot drift from the CSS that sets it.
export const MAIN_CONTENT_FRACTION = 0.85
export const MAIN_CONTENT_MAX_WIDTH = 1250

export const gridWidthFor = (viewport: Viewport) =>
  Math.min(Math.round(viewport.width * MAIN_CONTENT_FRACTION), MAIN_CONTENT_MAX_WIDTH)

export function parseViewport(value: string | undefined): Viewport | null {
  const match = /^(\d{2,5})x(\d{2,5})$/.exec(value ?? '')
  if (!match) return null

  const width = Number(match[1])
  const height = Number(match[2])
  if (width < 200 || height < 200 || width > 10000 || height > 10000) return null

  return { width, height }
}

export function rememberViewport() {
  const value = `${window.innerWidth}x${window.innerHeight}`
  if (document.cookie.includes(`${VIEWPORT_COOKIE}=${value}`)) return

  document.cookie = `${VIEWPORT_COOKIE}=${value}; path=/; max-age=31536000; SameSite=Lax`
}
