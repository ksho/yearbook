// Draws the unlit city once per size, and lists everything on it that the engine
// lights up: windows, trim, bulbs, beacons, lamps, the clock. Painted back to front, the
// view across the Schuylkill, so that a nearer building hides what is behind it.

import { CLUBS, PENN, TOWERS, type Point, type TowerName } from './landmarks'
import {
  WINDOW_STRIDE,
  type City,
  type Layout,
  type Picture,
  type Rect,
  type WindowTint,
} from './types'

/** One or more closed rings, filled even-odd, so that a second ring cuts a hole. */
type Shape = Point[][]

interface LitWindow {
  x: number
  y: number
  seedFloor: number
  seedA: number
  seedB: number
  tint: WindowTint
  led: boolean
}

/** Lines and rectangles that light together. */
interface Accent {
  color: string
  /** 0-23 round the colour wheel. */
  hue: number
  lines: Point[][]
  rects: Rect[]
  /** Draw the lines as strings of bulbs. */
  bulbs?: boolean
  boathouse?: boolean
}

/** Everything the drawing steps share. */
interface Site {
  ctx: CanvasRenderingContext2D
  pixelRatio: number
  layout: Layout
  /** Seeded, so the same size always builds the same city. */
  random: () => number
  between: (min: number, max: number) => number
  /** Window spacing. */
  pitchX: number
  pitchY: number
  windows: LitWindow[]
  accents: Accent[]
  beacons: number[]
  lamps: number[]
  clock: City['clock']
  statue: City['statue']
  psfs: City['psfs']
}

/** mulberry32. */
function seededRandom(seed: number): () => number {
  let state = seed
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const mix = (a: number, b: number, t: number) => a + (b - a) * t

/**
 * Even-odd point-in-shape. Done here instead of with isPointInPath, which is asked
 * thousands of times per build and costs far more per call on a phone.
 */
function contains(shape: Shape, x: number, y: number): boolean {
  let inside = false
  for (const ring of shape) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [ax, ay] = ring[i]
      const [bx, by] = ring[j]
      if (ay > y !== by > y && x < ax + ((y - ay) / (by - ay)) * (bx - ax)) {
        inside = !inside
      }
    }
  }
  return inside
}

function tracePath(ctx: CanvasRenderingContext2D, shape: Shape) {
  ctx.beginPath()
  for (const ring of shape) {
    ring.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)))
    ctx.closePath()
  }
}

function fillShape(
  ctx: CanvasRenderingContext2D,
  shape: Shape,
  style: string | CanvasGradient
) {
  ctx.fillStyle = style
  tracePath(ctx, shape)
  ctx.fill('evenodd')
}

/** Strokes whatever path was traced last. */
function outline(
  ctx: CanvasRenderingContext2D,
  color: string,
  lineWidth: number
) {
  ctx.strokeStyle = color
  ctx.lineWidth = lineWidth
  ctx.stroke()
}

function verticalGradient(
  ctx: CanvasRenderingContext2D,
  top: number,
  bottom: number,
  colors: string[]
): CanvasGradient {
  const gradient = ctx.createLinearGradient(0, top, 0, bottom)
  colors.forEach((color, i) =>
    gradient.addColorStop(i / (colors.length - 1), color)
  )
  return gradient
}

/** Fills the rows of a building, from its roof at `top` down to the river, with windows. */
function addWindows(
  site: Site,
  shape: Shape,
  left: number,
  right: number,
  top: number,
  style: { warm?: boolean; led?: boolean } = {}
) {
  const { layout, random, pitchX, pitchY } = site
  const { bankY } = layout
  const columns = Math.floor((right - left - 3) / pitchX)
  const margin = (right - left - columns * pitchX) / 2
  const w = pitchX * 0.5
  const h = pitchY * 0.52

  for (let y = top + pitchY * 0.8; y < bankY - 5; y += pitchY) {
    // Shared by the row, so that whole floors tend to light together.
    const floorSeed = random()
    for (let i = 0; i < columns; i++) {
      const seedFloor = 0.5 * random() + 0.5 * floorSeed
      const x = left + margin + (i + 0.25) * pitchX
      if (seedFloor > 0.74) continue
      // Both corners, with a little wall to spare.
      if (
        !contains(shape, x - 0.8, y - 1) ||
        !contains(shape, x + w + 0.8, y + h + 0.1)
      ) {
        continue
      }
      const pick = random()
      let tint: WindowTint = pick < 0.5 ? 0 : pick < 0.82 ? 1 : 2
      if (style.warm) tint = pick < 0.8 ? 0 : 2
      site.windows.push({
        x,
        y,
        seedFloor,
        seedA: random(),
        seedB: random(),
        tint,
        led: !!style.led,
      })
    }
  }
}

/** The stretches of a line that lie outside a shape. */
function outsideOf(shape: Shape, line: Point[]): Point[][] {
  const runs: Point[][] = []
  let run: Point[] = []
  for (let i = 0; i + 1 < line.length; i++) {
    const [ax, ay] = line[i]
    const [bx, by] = line[i + 1]
    const at = (t: number): Point => [mix(ax, bx, t), mix(ay, by, t)]

    // How far along this segment it crosses each side of the shape.
    const cuts = [0, 1]
    for (const ring of shape) {
      ring.forEach(([cx, cy], j) => {
        const [dx, dy] = ring[(j + 1) % ring.length]
        const slant = (bx - ax) * (dy - cy) - (by - ay) * (dx - cx)
        if (!slant) return
        const t = ((cx - ax) * (dy - cy) - (cy - ay) * (dx - cx)) / slant
        const u = ((cx - ax) * (by - ay) - (cy - ay) * (bx - ax)) / slant
        if (t > 0 && t < 1 && u >= 0 && u <= 1) cuts.push(t)
      })
    }
    cuts.sort((a, b) => a - b)

    for (let j = 0; j + 1 < cuts.length; j++) {
      if (contains(shape, ...at((cuts[j] + cuts[j + 1]) / 2))) {
        run = []
        continue
      }
      if (!run.length) runs.push((run = [at(cuts[j])]))
      run.push(at(cuts[j + 1]))
    }
  }
  return runs
}

/** Removes the windows and lit lines a newly painted nearer shape now covers. */
function hideBehind(
  site: Site,
  shape: Shape,
  left: number,
  right: number,
  top: number
) {
  const halfW = site.pitchX * 0.25
  const halfH = site.pitchY * 0.26
  site.windows = site.windows.filter(
    ({ x, y }) =>
      x + halfW * 2 < left ||
      x > right ||
      y < top ||
      !contains(shape, x + halfW, y + halfH)
  )
  for (const accent of site.accents) {
    accent.lines = accent.lines.flatMap((line) => outsideOf(shape, line))
  }
}

/** William Penn as his own picture. `place` turns feet into pixels. */
function drawPenn(
  place: (points: Point[]) => Point[],
  pixelRatio: number
): Picture {
  const parts = PENN.map(({ points, color }) => ({
    points: place(points),
    color,
  }))
  const xs = parts.flatMap(({ points }) => points.map(([x]) => x))
  const ys = parts.flatMap(({ points }) => points.map(([, y]) => y))
  const [top, bottom] = [Math.min(...ys), Math.max(...ys)]

  // From one whole pixel to another, so that he is not resampled on the way to the screen.
  const from = (edge: number) => Math.floor(edge * pixelRatio - 1) / pixelRatio
  const x = from(Math.min(...xs))
  const y = from(top)
  const canvas = document.createElement('canvas')
  canvas.width = Math.ceil((Math.max(...xs) - x) * pixelRatio) + 1
  canvas.height = Math.ceil((bottom - y) * pixelRatio) + 1
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('no 2d context for the statue')
  ctx.scale(pixelRatio, pixelRatio)
  ctx.translate(-x, -y)

  // Floodlit from the roof below him, so he is brightest at his feet.
  const bronze = verticalGradient(ctx, top, bottom, [
    '#a05f52',
    '#cf8744',
    '#ffd48a',
  ])
  for (const { points, color } of parts) {
    fillShape(ctx, [points], color || bronze)
  }
  return {
    canvas,
    at: { x, y, w: canvas.width / pixelRatio, h: canvas.height / pixelRatio },
  }
}

/** One landmark standing on the bank, centred on `x`. */
function drawTower(site: Site, name: TowerName, x: number, enlarge = 1) {
  const { ctx, layout } = site
  const { bankY, scale, width, poleX } = layout
  const tower = TOWERS[name]
  const unit = scale * enlarge
  const X = (feet: number) => x + feet * unit
  const Y = (feet: number) => bankY - feet * unit
  const place = (points: Point[]): Point[] =>
    points.map(([u, v]) => [X(u), Y(v)])

  const shape = [tower.outline].concat(tower.holes || []).map(place)
  const left = X(-tower.w / 2)
  const right = X(tower.w / 2)
  const top = Y(Math.max(...tower.outline.map(([, v]) => v)))

  fillShape(
    ctx,
    shape,
    verticalGradient(ctx, top, bankY, ['#2a1a66', '#170d44', '#0a0528'])
  )
  hideBehind(site, shape, left, right, top)

  ctx.save()
  tracePath(ctx, shape)
  ctx.clip('evenodd')
  // The face turned away from the ball stays dark.
  const shadeFrom = x < poleX ? X(-tower.w) : X((tower.shaft || tower.w) * 0.14)
  ctx.fillStyle = 'rgba(3,1,20,.42)'
  ctx.fillRect(shadeFrom, top, tower.w * unit * 0.86, bankY)
  tracePath(ctx, shape)
  outline(ctx, 'rgba(205,180,255,.42)', 1.3)
  ctx.restore()

  if (name === 'hall') {
    for (const { points } of PENN) fillShape(ctx, [place(points)], '#1b1050')
    site.statue = drawPenn(place, site.pixelRatio)
  }

  const topFloor = tower.windowsTo ? Y(tower.windowsTo) : top
  addWindows(site, shape, left, right, topFloor, tower)

  site.accents.push({
    color: tower.color,
    hue: Math.floor((x / width) * 24),
    lines: tower.trim.map(place),
    rects: tower.panels.map(([x0, y0, x1, y1]) => ({
      x: X(x0),
      y: Y(y1),
      w: (x1 - x0) * unit,
      h: (y1 - y0) * unit,
    })),
  })
  for (const [u, v] of tower.beacons) site.beacons.push(X(u), Y(v))

  if (tower.clock) {
    const [u, v, r] = tower.clock
    site.clock = { x: X(u), y: Y(v), r: r * unit }
  }

  // The rooftop frame. The engine writes the letters on it.
  if (tower.sign) {
    ctx.fillStyle = '#0a0424'
    ctx.fillRect(X(-62), Y(512), 124 * unit, 78 * unit)
    ctx.strokeStyle = 'rgba(255,90,100,.5)'
    ctx.lineWidth = 1
    ctx.strokeRect(X(-62), Y(512), 124 * unit, 78 * unit)
    site.psfs = { x, y: Y(450), size: 52 * unit, maxWidth: 106 * unit }
  }
}

/**
 * An anonymous building between the landmarks: flat, with a plant room, or peaked. The far
 * ones are hazed and have their lights painted in; the near ones get real windows.
 */
function drawFiller(site: Site, x: number, w: number, h: number, far: boolean) {
  const { ctx, random, between } = site
  const { bankY } = site.layout
  const y = bankY - h
  const roof = random()

  const ring: Point[] = [
    [x, bankY],
    [x, y],
  ]
  if (roof < 0.3) {
    ring.push(
      [x + w * 0.2, y],
      [x + w * 0.2, y - h * 0.06],
      [x + w * 0.7, y - h * 0.06],
      [x + w * 0.7, y]
    )
  } else if (roof < 0.42) {
    ring.push([x + w * 0.5, y - w * 0.35])
  }
  ring.push([x + w, y], [x + w, bankY])
  const shape = [ring]

  const colors = far ? ['#4a2183', '#8a2f86'] : ['#1d1150', '#0b0629']
  fillShape(ctx, shape, verticalGradient(ctx, y, bankY, colors))

  if (far) {
    ctx.fillStyle = '#ffd9b0'
    for (let i = 0; i < (w * h) / 90; i++) {
      ctx.globalAlpha = between(0.1, 0.45)
      ctx.fillRect(x + between(2, w - 3), between(y + 3, bankY), 1.2, 1.4)
    }
    ctx.globalAlpha = 1
    return
  }
  hideBehind(site, shape, x, x + w, y - w * 0.4)
  tracePath(ctx, shape)
  outline(ctx, 'rgba(190,160,255,.16)', 1)
  addWindows(site, shape, x, x + w, y)
}

/** The back row, hazed by distance and tallest behind the ball. */
function drawBackRow(site: Site) {
  const { between } = site
  const { width, poleX, scale } = site.layout
  for (let x = -20; x < width; ) {
    const w = between(52, 120) * scale
    const fromPole = Math.abs(x + w / 2 - poleX) / width
    const h = between(250, 470) * scale * (1.12 - fromPole * 0.7)
    drawFiller(site, x, w, h, true)
    x += w * between(0.8, 0.98)
  }
}

/**
 * Is there room east of the gap for the towers and the Ben Franklin Bridge? In feet, like the
 * buildings, so that it holds on a tall screen as well as a short one.
 */
function hasBridge({ wide, width, gap, scale }: Layout): boolean {
  return wide && (width - gap.right) / scale > 1300
}

/** A hanging cable from `from` to `to`, drooping by `droop` at its middle. */
function cable(from: Point, to: Point, steps: number, droop: number): Point[] {
  const points: Point[] = []
  for (let i = 0; i <= steps; i++) {
    const t = i / steps
    points.push([
      mix(from[0], to[0], t),
      mix(from[1], to[1], t) + droop * 4 * t * (1 - t),
    ])
  }
  return points
}

/** The Ben Franklin Bridge, off to the east: one tower, its cables and the deck. */
function drawBridge(site: Site) {
  const { ctx } = site
  const { width, bankY, scale, gap } = site.layout
  const room = width - gap.right
  const k = 1.25 * scale
  const deck = bankY - 128 * k
  const top = bankY - 392 * k
  const towerX = width - room * 0.27

  /** A point on the tower's west (-1) or east (1) leg. The legs lean in as they rise. */
  const leg = (side: number, y: number): Point => [
    towerX + side * mix(30, 22, (bankY - y) / (bankY - top)) * k,
    y,
  ]

  // The road climbs to the deck, and the west cable is anchored where it sets off.
  const anchor: Point = [gap.right + room * 0.5, bankY - 60 * k]
  const crest: Point = [towerX - 60 * k, deck]
  const road = [anchor, crest, [width, deck] as Point]
  const roadAt = (x: number) =>
    x < crest[0]
      ? mix(anchor[1], deck, (x - anchor[0]) / (crest[0] - anchor[0]))
      : deck

  // Each side's cable comes off the top of its own leg.
  const west = cable(anchor, leg(-1, top), 26, 46 * k)
  const east = cable(leg(1, top), [width + room * 0.35, top], 60, 66 * k)
  const eastInView = east.filter(([x]) => x < width + 20)

  const stroke = (lines: Point[][], lineWidth: number) => {
    ctx.beginPath()
    for (const line of lines) {
      line.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)))
    }
    outline(ctx, '#2c3f9e', lineWidth)
  }

  stroke([road], 5 * k)
  stroke(
    [-1, 1].map((side) => [leg(side, bankY), leg(side, top)]),
    9 * k
  )

  // Cross bracing above the deck
  const braces: Point[][] = []
  for (let i = 0; i < 4; i++) {
    const low = mix(deck, top, i / 4)
    const high = mix(deck, top, (i + 1) / 4)
    braces.push(
      [leg(-1, low), leg(1, high)],
      [leg(1, low), leg(-1, high)],
      [leg(-1, high), leg(1, high)]
    )
  }
  stroke(braces, 4 * k)
  stroke([west, eastInView], 3 * k)

  // Suspender ropes down to the road, from everywhere but the ends of the cables
  const ropes = west.slice(1, -1).concat(eastInView.slice(1))
  ctx.globalAlpha = 0.7
  stroke(
    ropes.map(([x, y]) => [
      [x, y],
      [x, roadAt(x)],
    ]),
    0.7
  )
  ctx.globalAlpha = 1

  site.accents.push({
    color: '#6f9bff',
    hue: 20,
    bulbs: true,
    rects: [],
    lines: [
      west,
      eastInView,
      [leg(-1, deck), leg(-1, top), leg(1, top), leg(1, deck)],
      road,
    ],
  })
  site.beacons.push(towerX - 20 * k, top - 3, towerX + 20 * k, top - 3)
}

/** The near buildings, kept low at the far east so the bridge can be seen over them. */
function drawMiddleRow(site: Site) {
  const { between, layout } = site
  const { width, scale, gap } = layout
  const bridge = hasBridge(layout)
  for (let x = -14; x < width; ) {
    const w = between(58, 112) * scale
    const east = (x + w / 2 - gap.right) / (width - gap.right)
    const low = bridge && east > 0.5 ? 0.42 : 1
    drawFiller(site, x, w, between(120, 330) * scale * low, false)
    x += w * between(0.9, 1.12)
  }
}

/** Left to right as they are seen, west of the ball and then east of it. */
function drawLandmarks(site: Site) {
  const { wide, width, gap } = site.layout
  if (!wide) {
    // A phone has room for six, placed by fractions of the width.
    drawTower(site, 'cc', width * 0.255)
    drawTower(site, 'ctc', width * 0.095)
    drawTower(site, 'bny', width * 0.385)
    drawTower(site, 'lib2', width * 0.8)
    drawTower(site, 'lib1', width * 0.925)
    drawTower(site, 'hall', width * 0.665, 1.28)
    return
  }

  const room = width - gap.right
  // Fractions of the way from the gap out to each edge.
  const west = (f: number) => gap.left - f * gap.left
  const east = (f: number) => gap.right + f * room

  drawTower(site, 'cira', west(0.715))
  drawTower(site, 'fmc', west(0.622))
  drawTower(site, 'comm', west(0.53))
  drawTower(site, 'ctc', west(0.425))
  drawTower(site, 'logan', west(0.315))
  drawTower(site, 'cc', west(0.205))
  drawTower(site, 'bny', west(0.085))

  if (!hasBridge(site.layout)) {
    drawTower(site, 'psfs', east(0.93))
    drawTower(site, 'lib1', east(0.7))
    drawTower(site, 'lib2', east(0.44))
    drawTower(site, 'hall', east(0.13), 1.3)
  } else {
    drawTower(site, 'psfs', east(0.47), 1.1)
    drawTower(site, 'lib1', east(0.368))
    drawTower(site, 'lib2', east(0.25))
    drawTower(site, 'hall', east(0.112), 1.3)
  }
}

const museumX = ({ scale, gap }: Layout) =>
  Math.max(scale * 200, gap.left * 0.07)

/** The Art Museum on its hill, with someone at the top of the steps, arms up. */
function drawArtMuseum(site: Site) {
  const { ctx, layout } = site
  const { bankY } = layout
  const x = museumX(layout)
  const k = layout.scale * 0.92
  const X = (feet: number) => x + feet * k
  const Y = (feet: number) => bankY - feet * k
  const shape = (points: Point[], style: string) =>
    fillShape(ctx, [points.map(([u, v]): Point => [X(u), Y(v)])], style)

  // The hill
  shape(
    [
      [-330, 0],
      [-230, 52],
      [230, 52],
      [330, 0],
    ],
    '#0d0730'
  )
  site.windows = site.windows.filter((window) => {
    const away = Math.abs(window.x - x)
    return (
      window.y < Y(112) ||
      (away > 222 * k && (window.y < Y(52) || away > 330 * k))
    )
  })

  // The steps
  shape(
    [
      [-60, 0],
      [-44, 52],
      [44, 52],
      [60, 0],
    ],
    '#4a2f63'
  )
  ctx.beginPath()
  for (let i = 1; i < 8; i++) {
    ctx.moveTo(X(-60 + i * 2), Y(i * 6.5))
    ctx.lineTo(X(60 - i * 2), Y(i * 6.5))
  }
  outline(ctx, 'rgba(255,200,130,.35)', 0.7)

  /** A floodlit colonnade under its pediment. */
  const temple = (
    centre: number,
    half: number,
    height: number,
    columns: number
  ) => {
    ctx.fillStyle = verticalGradient(ctx, Y(52 + height), Y(52), [
      '#ffd48a',
      '#c4702f',
    ])
    ctx.fillRect(X(centre - half), Y(52 + height), 2 * half * k, height * k)

    ctx.fillStyle = '#2a1548'
    const bay = (2 * half) / columns
    for (let i = 0; i < columns; i++) {
      const u = centre - half + (i + 0.5) * bay
      const dark = (half * k) / columns
      ctx.fillRect(X(u) - dark * 0.42, Y(52 + height), dark * 0.84, height * k)
    }

    const eaves = 60 + height
    const left: Point = [X(centre - half - 5), Y(eaves)]
    const peak: Point = [X(centre), Y(eaves + half * 0.42)]
    const right: Point = [X(centre + half + 5), Y(eaves)]
    fillShape(
      ctx,
      [
        [
          [left[0], Y(52 + height)],
          left,
          peak,
          right,
          [right[0], Y(52 + height)],
        ],
      ],
      '#1a0d45'
    )
    site.accents.push({
      color: '#ffc46b',
      hue: 3,
      lines: [[left, peak, right, left]],
      rects: [],
    })
  }

  shape(
    [
      [-205, 52],
      [-205, 92],
      [205, 92],
      [205, 52],
    ],
    '#1a0d45'
  )
  temple(-172, 34, 44, 5)
  temple(172, 34, 44, 5)
  temple(0, 62, 56, 8)

  // The figure
  const s = k * 1.5
  const feet = Y(50)
  ctx.fillStyle = ctx.strokeStyle = '#07031c'
  ctx.lineWidth = 5 * s
  ctx.lineCap = 'round'
  ctx.beginPath()
  ctx.arc(x, feet - 33 * s, 4.4 * s, 0, Math.PI * 2)
  ctx.fill()
  ctx.beginPath()
  // legs
  ctx.moveTo(x - 5 * s, feet)
  ctx.lineTo(x - 1.5 * s, feet - 14 * s)
  ctx.lineTo(x + 1.5 * s, feet - 14 * s)
  ctx.lineTo(x + 5 * s, feet)
  // body
  ctx.moveTo(x, feet - 14 * s)
  ctx.lineTo(x, feet - 24 * s)
  // raised arms
  ctx.moveTo(x - 13 * s, feet - 42 * s)
  ctx.lineTo(x - 6 * s, feet - 25 * s)
  ctx.lineTo(x + 6 * s, feet - 25 * s)
  ctx.lineTo(x + 13 * s, feet - 42 * s)
  ctx.stroke()
}

/** The treetops along the river wall, parted in front of the museum steps. */
function drawTrees(site: Site) {
  const { ctx, layout, between } = site
  const { width, bankY, wide, scale } = layout
  const steps = museumX(layout)
  ctx.fillStyle = '#07031e'
  for (let x = 0; x < width; x += between(5, 13)) {
    const r = between(3, 8) * (wide ? 1.15 : 0.9)
    if (wide && Math.abs(x - steps) < 72 * scale) continue
    ctx.beginPath()
    ctx.arc(x, bankY - r * 0.55, r, 0, Math.PI * 2)
    ctx.fill()
  }
}

/** One clubhouse, outlined in bulbs as the real ones are. */
function drawClubhouse(site: Site, x: number, w: number, index: number) {
  const base = site.layout.bankY - 1
  const h = w * 0.74
  const ring = CLUBS[index % CLUBS.length].map(
    ([u, v]): Point => [x + u * w, base - v * h]
  )
  fillShape(site.ctx, [ring], '#0b0528')
  hideBehind(site, [ring], x - w / 2, x + w / 2, site.layout.bankY - h * 1.2)

  const porch = base - h * 0.32
  const doorway = (from: number): Rect => ({
    x: x + w * from,
    y: base - h * 0.24,
    w: w * 0.16,
    h: h * 0.22,
  })
  site.accents.push({
    color: '#ffe2b0',
    hue: index * 2,
    lines: [
      ring,
      [
        [x - w * 0.45, porch],
        [x + w * 0.45, porch],
      ],
    ],
    rects: [doorway(-0.26), doorway(0.1)],
    bulbs: true,
    boathouse: true,
  })
}

/**
 * Boathouse Row: a long run west of the ball on a wide screen, the whole bank on a phone.
 * Either way it carries on across the gap where the ball comes down.
 */
function drawBoathouseRow(site: Site) {
  const { wide, scale, gap } = site.layout

  if (wide) {
    const w = Math.max(36, scale * 122)
    const step = w * 1.03
    const first = gap.left - w * 0.62
    let count = 0
    for (let x = first; x > scale * 400 + w * 0.5 && count < 12; x -= step) {
      drawClubhouse(site, x, w, count++)
    }
    for (let x = first + step; x < gap.right - w * 0.38; x += step) {
      drawClubhouse(site, x, w, count++)
    }
    return
  }

  const w = Math.min(30, (gap.left - 4) / 3)
  for (let i = 0; i < 3; i++) {
    drawClubhouse(site, gap.left - w * (0.55 + i), w, i)
    drawClubhouse(site, gap.right + w * (0.55 + i), w, i + 3)
  }
  const from = gap.left - w * 0.55
  const span = gap.right + w * 0.55 - from
  const spaces = Math.round(span / w)
  for (let i = 1; i < spaces; i++) {
    drawClubhouse(site, from + (span * i) / spaces, w, i + 5)
  }
}

/** Lamps along the bank east of the ball. */
function placeLamps(site: Site) {
  const { wide, width, bankY, gap } = site.layout
  if (!wide) return
  for (let x = gap.right + 22; x < width; x += 30) {
    site.lamps.push(x, bankY - 7)
  }
}

function packWindows(site: Site): Float32Array {
  const { words } = site.layout
  const packed = new Float32Array(site.windows.length * WINDOW_STRIDE)
  site.windows.forEach((window, i) => {
    const { x, y } = window
    const behindWords =
      x > words.x &&
      x < words.x + words.w &&
      y > words.y &&
      y < words.y + words.h
    const flags = (window.led ? 1 : 0) + (behindWords ? 2 : 0)
    packed.set(
      [x, y, window.seedFloor, window.seedA, window.seedB, window.tint, flags],
      i * WINDOW_STRIDE
    )
  })
  return packed
}

/** `#rrggbb` to three 0-1 channels. */
function channels(color: string): [number, number, number] {
  const value = parseInt(color.slice(1), 16)
  return [(value >> 16) / 255, ((value >> 8) & 255) / 255, (value & 255) / 255]
}

/** Flattens the accents into one piece per line segment and rectangle. */
function packPieces({ accents }: Site): Float32Array {
  const packed: number[] = []

  accents.forEach((accent, index) => {
    const [r, g, b] = channels(accent.color)
    const hue = (((accent.hue % 24) + 24) % 24) / 24
    const group = index + (accent.boathouse ? 1000 : 0)
    const push = (
      from: Point,
      to: Point,
      previous: Point,
      next: Point,
      kind: number,
      along: number
    ) => {
      packed.push(
        from[0],
        from[1],
        to[0],
        to[1],
        previous[0],
        previous[1],
        next[0],
        next[1],
        r,
        g,
        b,
        hue,
        kind,
        along,
        group
      )
    }

    for (const points of accent.lines) {
      let along = 0
      for (let i = 0; i + 1 < points.length; i++) {
        const from = points[i]
        const to = points[i + 1]
        const previous = points[i - 1] || from
        const next = points[i + 2] || to
        push(from, to, previous, next, accent.bulbs ? 1 : 0, along)
        along += Math.hypot(to[0] - from[0], to[1] - from[1])
      }
    }
    for (const { x, y, w, h } of accent.rects) {
      const from: Point = [x, y]
      const to: Point = [x + w, y + h]
      push(from, to, from, to, 2, 0)
    }
  })

  return new Float32Array(packed)
}

export function buildCity(layout: Layout, pixelRatio: number): City {
  const art = document.createElement('canvas')
  art.width = layout.width * pixelRatio
  art.height = layout.height * pixelRatio
  const ctx = art.getContext('2d')
  if (!ctx) throw new Error('no 2d context for the city')
  ctx.scale(pixelRatio, pixelRatio)
  ctx.lineJoin = 'round'

  const random = seededRandom(1682)
  const site: Site = {
    ctx,
    pixelRatio,
    layout,
    random,
    between: (min, max) => min + random() * (max - min),
    pitchX: Math.max(4.4, layout.scale * 15),
    pitchY: Math.max(4.8, layout.scale * 15.5),
    windows: [],
    accents: [],
    beacons: [],
    lamps: [],
    clock: { x: 0, y: 0, r: 0 },
    statue: null,
    psfs: null,
  }

  // Back to front
  drawBackRow(site)
  if (hasBridge(layout)) drawBridge(site)
  drawMiddleRow(site)
  drawLandmarks(site)
  if (layout.wide) drawArtMuseum(site)
  drawTrees(site)
  drawBoathouseRow(site)
  placeLamps(site)

  return {
    art,
    windows: packWindows(site),
    windowSize: { w: site.pitchX * 0.5, h: site.pitchY * 0.52 },
    pieces: packPieces(site),
    beacons: new Float32Array(site.beacons),
    lamps: new Float32Array(site.lamps),
    clock: site.clock,
    statue: site.statue,
    psfs: site.psfs,
  }
}
