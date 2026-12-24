import type { Layout, Rect } from './types'

/** The tallest thing in the city: the Comcast Technology Center, in feet. */
const TALLEST = 1121

/** From this width up there is room for the full skyline. */
const WIDE_MIN_WIDTH = 900

/**
 * Works out where everything goes for one screen size.
 *
 * `words` is where the CSS in pages/enter.tsx put the wordmark and field. The page positions
 * them itself so they are right in the server's HTML, before any of this has loaded; the ball
 * is sized here with the same numbers, so a change to one needs the other.
 */
export function computeLayout(
  width: number,
  height: number,
  words: Rect
): Layout {
  // A phone on its side has no height to stack the ball over the words.
  const side = height < 520 && width > height * 1.2
  const wide = width >= WIDE_MIN_WIDTH || side

  const radius = side
    ? Math.min(width * 0.17, height * 0.235)
    : Math.min(width * 0.235, height * (wide ? 0.165 : 0.15))
  const poleX = side ? width * 0.68 : width / 2
  const topY = radius + height * (wide ? 0.055 : 0.045)
  const bankY = height - Math.max(side ? 40 : 56, height * 0.12)
  const scale =
    (wide ? height * 0.5 : Math.min(height * 0.45, width * 0.9)) / TALLEST

  return {
    width,
    height,
    wide,
    side,
    radius,
    poleX,
    topY,
    // The extra 0.15 is the fitting under the ball, which is what actually touches down.
    landY: bankY - radius * 1.15,
    bankY,
    scale,
    gap: { left: poleX - radius * 1.1, right: poleX + radius * 1.1 },
    words,
  }
}
