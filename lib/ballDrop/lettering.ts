import type { City, Rect } from './types'

/** How far the neon glow is allowed to spill past the letters. */
const SPILL = 20

export interface Lettering {
  canvas: HTMLCanvasElement
  /** Where the picture goes on screen. */
  at: Rect
}

/**
 * The PSFS letters with their red glow, drawn once: blurred text is the slowest thing a 2D
 * canvas does. Their own picture rather than part of the city's, because they flicker.
 */
export function drawPsfs(
  { x, y, size, maxWidth }: NonNullable<City['psfs']>,
  pixelRatio: number
): Lettering {
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('no 2d context for the lettering')

  canvas.width = Math.ceil((maxWidth + SPILL * 2) * pixelRatio)
  canvas.height = Math.ceil((size * 1.2 + SPILL * 2) * pixelRatio)
  const w = canvas.width / pixelRatio
  const h = canvas.height / pixelRatio
  ctx.scale(pixelRatio, pixelRatio)
  ctx.textAlign = 'center'
  ctx.font = `900 ${size}px "Arial Black", Impact, sans-serif`
  ctx.fillStyle = '#ff6468'
  ctx.shadowColor = '#ff1830'
  // Unlike everything else on a canvas, a shadow's blur ignores the scale.
  ctx.shadowBlur = 12 * pixelRatio
  ctx.fillText('PSFS', maxWidth / 2 + SPILL, SPILL + size, maxWidth)

  return {
    canvas,
    at: { x: x - maxWidth / 2 - SPILL, y: y - size - SPILL, w, h },
  }
}
