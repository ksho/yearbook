import { SIGN_YEAR } from './constants'
import type { City, Layout, Rect } from './types'

const YEAR_FONT = '-apple-system, "Segoe UI", Roboto, sans-serif'

/** How far a neon glow is allowed to spill past its sign. */
const SPILL = 44
const DIGIT_SPILL = 26
const PSFS_SPILL = 20

/** A piece of the lettering: where it is in the texture (0-1) and where it goes on screen. */
export interface Sprite {
  uv: Rect
  at: Rect
}

export interface Lettering {
  canvas: HTMLCanvasElement
  year: {
    off: Sprite
    blank: Sprite
    lit: Sprite
    /** 0 to 9, placed as the first of the four digits. `step` is the distance to the next. */
    digits: Sprite[]
    step: number
  } | null
  psfs: Sprite | null
}

/**
 * Every glowing word in the scene, drawn once into a single texture. Blurred text is the
 * slowest thing a 2D canvas does, and the year changes sixteen times in the two and a half
 * seconds the ball is falling, so the count is assembled from ready-made digits.
 */
export function drawLettering(
  { panel }: Layout,
  psfs: City['psfs'],
  pixelRatio: number
): Lettering {
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('no 2d context for the lettering')

  const digits = '0123456789'.split('')
  const yearFont = (size: number) => `800 ${size}px ${YEAR_FONT}`

  // Every digit gets the width of the widest, so the count does not jitter.
  let size = 0
  let step = 0
  if (panel) {
    ctx.font = yearFont(100)
    const widest =
      Math.max(...digits.map((digit) => ctx.measureText(digit).width)) / 100
    size = Math.min(panel.fontSize, (panel.w * 0.88) / (4 * widest))
    step = widest * size
  }

  const sign = panel
    ? { w: panel.w + SPILL * 2, h: panel.signH + SPILL * 2 }
    : { w: 0, h: 0 }
  const digit = panel
    ? { w: step + DIGIT_SPILL * 2, h: panel.signH + DIGIT_SPILL * 2 }
    : { w: 0, h: 0 }
  const label = psfs
    ? { w: psfs.maxWidth + PSFS_SPILL * 2, h: psfs.size * 1.2 + PSFS_SPILL * 2 }
    : { w: 0, h: 0 }

  // Three signs down the page, then two rows of five digits, then PSFS.
  const width = Math.max(1, sign.w, digit.w * 5, label.w)
  const height = Math.max(1, sign.h * 3 + digit.h * 2 + label.h)
  canvas.width = Math.ceil(width * pixelRatio)
  canvas.height = Math.ceil(height * pixelRatio)
  ctx.scale(pixelRatio, pixelRatio)
  ctx.textAlign = 'center'

  const sprite = (x: number, y: number, at: Rect): Sprite => ({
    uv: {
      x: (x * pixelRatio) / canvas.width,
      y: (y * pixelRatio) / canvas.height,
      w: (at.w * pixelRatio) / canvas.width,
      h: (at.h * pixelRatio) / canvas.height,
    },
    at,
  })
  // Unlike everything else on a canvas, a shadow's blur ignores the scale.
  const glow = (color: string, blur: number) => {
    ctx.shadowColor = color
    ctx.shadowBlur = blur * pixelRatio
  }

  let year: Lettering['year'] = null
  if (panel) {
    const { signH } = panel
    const baseline = signH * 0.53
    const text = String(SIGN_YEAR).split('')

    const drawSign = (
      row: number,
      line: string,
      lineGlow: string,
      write: (x: number, y: number) => void
    ) => {
      const top = row * sign.h
      const x = SPILL
      const y = top + SPILL
      ctx.save()
      ctx.beginPath()
      ctx.rect(0, top, sign.w, sign.h)
      ctx.clip()
      ctx.fillStyle = '#05021a'
      ctx.fillRect(x, y, panel.w, signH)
      ctx.fillStyle = line
      glow(lineGlow, 14)
      ctx.fillRect(x, y, panel.w, 2)
      ctx.textBaseline = 'middle'
      ctx.font = yearFont(size)
      write(x + panel.w / 2 - step * 1.5, y + baseline)
      ctx.restore()
      return sprite(0, top, {
        x: panel.x - SPILL,
        y: panel.y - SPILL,
        w: sign.w,
        h: sign.h,
      })
    }

    const off = drawSign(0, '#8f79e6', '#8a6bff', (x, y) => {
      glow('transparent', 0)
      ctx.fillStyle = 'rgba(120,95,230,.16)'
      ctx.strokeStyle = 'rgba(190,172,255,.75)'
      ctx.lineWidth = 1.4
      text.forEach((character, i) => {
        ctx.fillText(character, x + i * step, y)
        ctx.strokeText(character, x + i * step, y)
      })
    })
    const blank = drawSign(1, '#8f79e6', '#8a6bff', () => {})
    const lit = drawSign(2, '#fff', '#ff6ac1', (x, y) => {
      ctx.fillStyle = '#fff'
      // Both glows go down before the last pass of plain white, which keeps the digits clean.
      for (const color of ['#ff6ac1', '#8a6bff', 'transparent']) {
        glow(color, 40)
        text.forEach((character, i) => ctx.fillText(character, x + i * step, y))
      }
    })

    ctx.textBaseline = 'middle'
    ctx.font = yearFont(size)
    ctx.fillStyle = '#ece6ff'
    glow('#8a6bff', DIGIT_SPILL * 0.8)
    const firstX = panel.x + panel.w / 2 - step * 2
    year = {
      off,
      blank,
      lit,
      step,
      digits: digits.map((character, i) => {
        const x = (i % 5) * digit.w
        const y = sign.h * 3 + Math.floor(i / 5) * digit.h
        ctx.fillText(character, x + digit.w / 2, y + DIGIT_SPILL + baseline)
        return sprite(x, y, {
          x: firstX - DIGIT_SPILL,
          y: panel.y - DIGIT_SPILL,
          w: digit.w,
          h: digit.h,
        })
      }),
    }
  }

  let psfsSprite: Sprite | null = null
  if (psfs) {
    const top = sign.h * 3 + digit.h * 2
    ctx.font = `900 ${psfs.size}px "Arial Black", Impact, sans-serif`
    ctx.textBaseline = 'alphabetic'
    ctx.fillStyle = '#ff6468'
    glow('#ff1830', 12)
    ctx.fillText(
      'PSFS',
      label.w / 2,
      top + PSFS_SPILL + psfs.size,
      psfs.maxWidth
    )
    psfsSprite = sprite(0, top, {
      x: psfs.x - label.w / 2,
      y: psfs.y - psfs.size - PSFS_SPILL,
      w: label.w,
      h: label.h,
    })
  }

  return { canvas, year, psfs: psfsSprite }
}
