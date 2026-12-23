// Shared shapes for the ball drop on the passphrase page. See engine.ts for how they fit
// together. Every length is in CSS pixels, y down, origin at the top left of the canvas.

/** The two looks being compared on the live page. Both are off by default. */
export interface Look {
  /** Words to the left and a bigger ball to the right. Ignored where there is no room. */
  side: boolean
  /** The lit year on the building under the ball. Without it the ball lands by the river. */
  yearPanel: boolean
}

export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

export interface Layout {
  width: number
  height: number
  /** Wide enough for the desktop skyline. */
  wide: boolean
  /** The words really are beside the ball, whether asked for or forced by a short screen. */
  side: boolean
  yearPanel: boolean
  /** Ball radius, the x it falls down, and its centre at the top and bottom of the fall. */
  radius: number
  poleX: number
  topY: number
  landY: number
  /** Top edge of the river. Everything in the city stands on this line. */
  bankY: number
  /** Pixels per foot. The landmarks are drawn from their real heights. */
  scale: number
  /** The building with the year on it, or null when the panel is off. */
  panel: {
    x: number
    y: number
    w: number
    signH: number
    fontSize: number
  } | null
  /**
   * The stretch of riverbank the landmarks keep clear, centred on the pole: the panel, or
   * room for the ball when there is no panel.
   */
  gap: { left: number; right: number }
  /** Where the wordmark and field sit. Windows behind it are dimmed. */
  words: Rect
}

/** Colours a window can be. The numbers are what the shader indexes by. */
export type WindowTint = 0 | 1 | 2

/** Floats per window in `City.windows`: x, y, seedFloor, seedA, seedB, tint, flags. */
export const WINDOW_STRIDE = 7

/**
 * Floats per piece in `City.pieces`: ax, ay, bx, by, prevX, prevY, nextX, nextY, r, g, b,
 * hue (0-1), kind, along, group.
 *
 * kind 0 is a solid line from a to b, 1 the same line as a string of bulbs, 2 a filled
 * rectangle with corners a and b. `prev` and `next` are the neighbouring points of the
 * polyline (a repeated for the first, b for the last), so the shader can tell which segment
 * owns a pixel and never lights a joint twice. `along` is the distance from the start of the
 * polyline to a, which keeps the bulbs evenly spaced across joints.
 */
export const PIECE_STRIDE = 15

/** Everything the engine needs to know about the city, built once per size and look. */
export interface City {
  /** The unlit city on transparency, at `pixelRatio`. */
  art: HTMLCanvasElement
  windows: Float32Array
  /** Every window is the same size. */
  windowSize: { w: number; h: number }
  pieces: Float32Array
  /** Red aircraft lights. x, y pairs. */
  beacons: Float32Array
  /** Lamps along the riverbank. x, y pairs. */
  lamps: Float32Array
  clock: { x: number; y: number; r: number }
  /** The PSFS letters: baseline centre, font size and the widest they may run. */
  psfs: { x: number; y: number; size: number; maxWidth: number } | null
}
