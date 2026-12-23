// The ball drop: a Times Square ball over Philadelphia, drawn with WebGL.
//
// The processor's whole job each frame is to work out a couple of dozen numbers -- the time,
// where the ball is, how lit up everything should be -- and hand them over. Every window,
// facet, spark and snowflake then finds its own place and colour in shaders.ts. The one
// picture that is painted, the unlit city, is painted once per screen size (city.ts).
//
// Each frame is up to three passes:
//   1. the ball, tiny, then blurred twice, for its glow
//   2. the scene upside down at low resolution, for the river (every other frame)
//   3. the scene itself, straight to the screen

import { buildCity } from './city'
import {
  FALL_SECONDS,
  FIRST_YEAR,
  PARTY_SECONDS,
  SIGN_YEAR,
  STILL_SECONDS,
} from './constants'
import {
  Pool,
  compilePrograms,
  type Mesh,
  type Program,
  type Programs,
  type Target,
} from './gl'
import { computeLayout } from './layout'
import { drawLettering, type Lettering, type Sprite } from './lettering'
import {
  CLOUD_HEIGHT,
  CLOUD_WIDTH,
  cloudNoise,
  fleckDirections,
  geodesicBall,
  randoms,
} from './meshes'
import { MAX_RIPPLES, TRAIL_STEPS, type ShaderName } from './shaders'
import {
  PIECE_STRIDE,
  WINDOW_STRIDE,
  type City,
  type Layout,
  type Look,
  type Rect,
} from './types'

export interface BallDrop {
  /** A keystroke: a ripple of light, and a brighter city the longer the phrase is. */
  type: (length: number) => void
  check: () => void
  wrong: () => void
  /** Starts the fall and says how many seconds the whole show takes. */
  drop: () => number
  /** Back to the start, for a page the browser kept and has brought back. */
  reset: () => void
  /** Rebuilds for a new size or look. */
  resize: () => void
  destroy: () => void
}

export interface BallDropOptions {
  look: () => Look
  /** Where the wordmark and field are, in the canvas's CSS pixels. */
  words: () => Rect
  reducedMotion: boolean
}

const IDLE = 0
const CHECKING = 1
const FALLING = 2
const LANDED = 3

const NEVER = -99
/** Phones report 3; past 2 the eye gains nothing here and the GPU does twice the work. */
const MAX_PIXEL_RATIO = 2
/** About a 4K screen. Beyond that the sky alone is too many pixels for a laptop's GPU. */
const MAX_PIXELS = 8.3e6

const FRAME_FLOATS = 20 + MAX_RIPPLES * 4
const VIEW_FLOATS = 8
const BAR_FLOATS = 11
const MAX_BARS = 10
const MAX_SPARKS = 120
/** The glow is drawn from a picture of the ball this many radii across. */
const GLOW_SPAN = 3.3
/** How long a rocket climbs before it bursts, as in the sparks shader. */
const CLIMB_SECONDS = 0.6
const LONGEST_SPARK = 3.2

const clamp = (value: number, min = 0, max = 1) =>
  Math.min(max, Math.max(min, value))
const mix = (a: number, b: number, t: number) => a + (b - a) * t
const between = (min: number, max: number) => mix(min, max, Math.random())
const hex = (color: number): [number, number, number] => [
  (color >> 16) / 255,
  ((color >> 8) & 255) / 255,
  (color & 255) / 255,
]

const POLE_EDGE = hex(0x4a4084)
const POLE_MIDDLE = hex(0xf2eeff)
const FITTING = hex(0xb9aee6)
const FITTING_DARK = hex(0x4a3d86)
const ROOF_OFF = hex(0x8f79e6)
const WHITE = hex(0xffffff)
const WALL = hex(0xffcd96)

/** A bright colour from the wheel, `turn` going once round from 0 to 1. */
function vivid(turn: number): [number, number, number] {
  const channel = (n: number) => {
    const k = (n + turn * 12) % 12
    return 0.66 - 0.3264 * clamp(Math.min(k - 3, 9 - k), -1, 1)
  }
  return [channel(0), channel(8), channel(4)]
}

interface Firework {
  bursts: number
  x: number
  y: number
  hue: number
  /** 0 round, 1 ring, 2 willow, 3 two-tone. */
  type: number
  sparks: number
  turn: number
  reach: number
}

/** The part of the scene that depends on the size of the screen. */
interface Stage {
  pool: Pool
  layout: Layout
  city: City
  art: WebGLTexture | null
  letters: Lettering
  lettersTexture: WebGLTexture | null
  windows: Mesh
  pieces: Mesh
  points: Mesh
  mirror: Target
  mirrorView: number[]
  pixelRatio: number
}

/**
 * Canvases whose browser has no graphics chip to speak of. Remembered because a canvas hands
 * back the context it already has, whatever is asked of it, when the scene starts again.
 */
const slowCanvases = new WeakSet<HTMLCanvasElement>()

function openContext(canvas: HTMLCanvasElement) {
  const attributes: WebGLContextAttributes = {
    alpha: false,
    antialias: false, // every shader softens its own edges
    depth: false,
    stencil: false,
  }
  const fast = canvas.getContext('webgl2', {
    ...attributes,
    failIfMajorPerformanceCaveat: true,
  })
  if (fast) return fast
  slowCanvases.add(canvas)
  return canvas.getContext('webgl2', attributes)
}

/**
 * Resolves once the first frame is ready to show, or to null where there is no WebGL 2, in
 * which case the page keeps its plain night sky.
 */
export async function createBallDrop(
  canvas: HTMLCanvasElement,
  options: BallDropOptions
): Promise<BallDrop | null> {
  const gl = openContext(canvas)
  if (!gl) return null
  // Animating in software would bog down the field, so there the scene is a still picture,
  // redrawn only when something happens.
  const still = options.reducedMotion || slowCanvases.has(canvas)

  const programs = await compilePrograms(gl, ['Frame', 'View'])
  if (!programs) return null
  const stage = await buildStage(gl, canvas, options)
  return new Scene(gl, canvas, programs, options, still, stage)
}

/** Lets anything waiting, such as a keystroke, go first. */
const breathe = () => new Promise<void>((resolve) => setTimeout(resolve))

/**
 * Paints and uploads the city for the canvas's current size. On a slow phone that is a third
 * of a second of work, at the very moment someone starts typing, so it is done in steps.
 */
async function buildStage(
  gl: WebGL2RenderingContext,
  canvas: HTMLCanvasElement,
  options: BallDropOptions
): Promise<Stage> {
  const width = Math.max(1, canvas.clientWidth)
  const height = Math.max(1, canvas.clientHeight)
  const layout = computeLayout(width, height, options.look(), options.words())

  const largest = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number
  const pixelRatio = Math.min(
    window.devicePixelRatio || 1,
    MAX_PIXEL_RATIO,
    Math.sqrt(MAX_PIXELS / (width * height)),
    largest / Math.max(width, height)
  )

  await breathe()
  const city = buildCity(layout, pixelRatio)
  await breathe()
  const pool = new Pool(gl)
  const art = pool.picture(city.art)
  await breathe()
  const letters = drawLettering(layout, city.psfs, pixelRatio)
  const lettersTexture = pool.picture(letters.canvas)
  await breathe()

  // The river shows the city squashed: this many times its own depth, turned over.
  const { bankY, landY, radius } = layout
  const depth = height - bankY
  const squash = clamp((bankY - landY + radius * 0.4) / depth, 2, 4.4)
  const mirrored = Math.min(depth * squash, bankY)
  const mirror = pool.target(width * 0.75, mirrored * 0.6)

  return {
    pool,
    layout,
    city,
    art,
    letters,
    lettersTexture,
    windows: pool.mesh(city.windows, [4, WINDOW_STRIDE - 4], true),
    pieces: pool.mesh(city.pieces, [4, 4, 4, PIECE_STRIDE - 12], true),
    points: pool.mesh(pointsOfLight(layout, city), [4], false),
    mirror,
    mirrorView: [
      2 / width,
      -2 / mirrored,
      -1,
      (2 * bankY) / mirrored - 1,
      Math.sqrt((mirror.width / width) * (mirror.height / mirrored)),
    ],
    pixelRatio,
  }
}

/** Stars, then lamps, then aircraft lights: x, y, kind, seed. */
function pointsOfLight(
  { width, bankY, wide }: Layout,
  { lamps, beacons }: City
) {
  const points: number[] = []
  for (let i = 0; i < (wide ? 190 : 90); i++) {
    points.push(
      Math.random() * width,
      Math.random() * bankY * 0.6,
      0,
      Math.random()
    )
  }
  for (let i = 0; i < lamps.length; i += 2)
    points.push(lamps[i], lamps[i + 1], 1, 0)
  for (let i = 0; i < beacons.length; i += 2)
    points.push(beacons[i], beacons[i + 1], 2, i / 2)
  return new Float32Array(points)
}

class Scene implements BallDrop {
  private readonly pool: Pool
  private readonly frame = new Float32Array(FRAME_FLOATS)
  private readonly bars = new Float32Array(MAX_BARS * BAR_FLOATS)
  private barCount = 0

  private readonly frameBuffer: WebGLBuffer | null
  private readonly views: Record<
    'screen' | 'mirror' | 'ball',
    WebGLBuffer | null
  >
  private readonly empty: WebGLVertexArrayObject | null
  private readonly clouds: WebGLTexture | null
  private readonly meshes: Record<
    'corners' | 'faces' | 'flecks' | 'sparks' | 'snow' | 'confetti' | 'bars',
    Mesh
  >
  private readonly glow: { raw: Target; near: Target; far: Target }
  /** Counts rebuilds, so that only the latest one asked for is used. */
  private builds = 0

  // What is happening
  private mode = IDLE
  private since = 0
  private wrongAt = NEVER
  private charge = 0
  private chargeTo = 0
  private wordsShown = 1
  private ripples: { at: number; direction: number[] }[] = []
  private fireworks: Firework[] = []

  // The clock
  private readonly start = performance.now()
  private time = 0
  private spin = 0
  private frames = 0
  private request = 0
  private awakeUntil = 0

  // Picture quality
  private pixelRatio = 1
  private paces: number[] = []
  private trial: { pace: number; pixelRatio: number } | null = null
  private settled = false

  constructor(
    private readonly gl: WebGL2RenderingContext,
    private readonly canvas: HTMLCanvasElement,
    private readonly programs: Programs,
    private readonly options: BallDropOptions,
    private readonly still: boolean,
    private stage: Stage
  ) {
    const pool = (this.pool = new Pool(gl))
    this.frameBuffer = pool.uniforms(FRAME_FLOATS)
    this.views = {
      screen: pool.uniforms(VIEW_FLOATS),
      mirror: pool.uniforms(VIEW_FLOATS),
      ball: pool.uniforms(VIEW_FLOATS),
    }
    this.empty = pool.mesh(new Float32Array(1), [1], false).vao

    this.clouds = pool.texture({ repeatX: true })
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.R8,
      CLOUD_WIDTH,
      CLOUD_HEIGHT,
      0,
      gl.RED,
      gl.UNSIGNED_BYTE,
      cloudNoise()
    )
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4)

    const ball = geodesicBall()
    this.meshes = {
      corners: pool.mesh(ball.corners, [3, 4, 1], false),
      faces: pool.mesh(ball.faces, [4, 1], true),
      flecks: pool.mesh(fleckDirections(90), [4, 1], true),
      sparks: pool.mesh(randoms(MAX_SPARKS), [4], true),
      snow: pool.mesh(randoms(190), [4], false),
      confetti: pool.mesh(randoms(600), [4, 4], true),
      bars: pool.mesh(this.bars, [4, 4, 3], true),
    }
    this.glow = {
      raw: pool.target(160, 160),
      near: pool.target(88, 88),
      far: pool.target(30, 30),
    }

    // Never cleared or depth-tested: the sky covers everything. One blend for all of it.
    gl.disable(gl.DEPTH_TEST)
    gl.enable(gl.BLEND)
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
    gl.useProgram(programs.bloom.program)
    gl.uniform1i(programs.bloom.uniform('far'), 1)
    gl.bindBufferBase(gl.UNIFORM_BUFFER, 0, this.frameBuffer)

    this.useStage(stage)
    this.render(0)
    this.wake()
  }

  // ---- What the page can ask for

  type(length: number) {
    this.chargeTo = clamp(length / 24)
    const turn = between(0, Math.PI * 2)
    const z = between(0.35, 0.95)
    const ring = Math.sqrt(1 - z * z)
    this.ripples.push({
      at: this.now(),
      direction: [Math.cos(turn) * ring, Math.sin(turn) * ring, z],
    })
    if (this.ripples.length > MAX_RIPPLES) this.ripples.shift()
    this.wake()
  }

  check() {
    this.chargeTo = 1
    this.enter(CHECKING)
  }

  wrong() {
    this.wrongAt = this.now()
    this.chargeTo = 0
    this.enter(IDLE)
  }

  drop() {
    if (this.still) {
      this.enter(LANDED)
      return STILL_SECONDS
    }
    this.enter(FALLING)
    this.planFireworks(this.since + FALL_SECONDS)
    return FALL_SECONDS + PARTY_SECONDS
  }

  reset() {
    this.fireworks = []
    this.ripples = []
    this.wrongAt = NEVER
    this.charge = this.chargeTo = 0
    this.enter(IDLE)
  }

  async resize() {
    const build = ++this.builds
    const stage = await buildStage(this.gl, this.canvas, this.options)
    if (build !== this.builds) return stage.pool.free()
    this.stage.pool.free()
    this.useStage(stage)
    this.wake()
  }

  destroy() {
    cancelAnimationFrame(this.request)
    this.builds++
    this.stage.pool.free()
    this.pool.free()
    for (const name of Object.keys(this.programs) as ShaderName[]) {
      this.gl.deleteProgram(this.programs[name].program)
    }
  }

  // ---- Time

  private now() {
    return (performance.now() - this.start) / 1000
  }

  private enter(mode: number) {
    this.mode = mode
    this.since = this.now()
    this.wake()
  }

  /** Keeps the frames coming. A still scene only runs long enough for a change to settle. */
  private wake() {
    this.awakeUntil = this.now() + 2.5
    if (!this.request) this.request = requestAnimationFrame(this.tick)
  }

  private readonly tick = (stamp: number) => {
    const time = Math.max(0, (stamp - this.start) / 1000)
    const gap = time - this.time
    this.time = time
    if (!this.still) this.keepPace(gap)
    this.render(clamp(gap, 0, 0.05))
    const more = !this.still || time < this.awakeUntil
    this.request = more ? requestAnimationFrame(this.tick) : 0
  }

  /**
   * Draws fewer pixels if the device cannot keep up, and puts them back if that did not
   * help. An iPhone in Low Power Mode runs every page at 30 frames a second however little
   * there is to draw, and blurring the picture would gain it nothing.
   */
  private keepPace(gap: number) {
    // A gap this long is a hidden tab, not a slow one. The first frames carry the page's
    // own start-up.
    if (this.settled || gap > 0.25 || this.frames < 30) return
    this.paces.push(gap)
    if (this.paces.length < 45) return
    const pace =
      this.paces.reduce((sum, each) => sum + each, 0) / this.paces.length
    this.paces = []

    if (this.trial && pace > this.trial.pace * 0.85) {
      this.setPixelRatio(this.trial.pixelRatio)
      this.settled = true
    } else if (pace > 1 / 45 && this.pixelRatio > 1) {
      this.trial = { pace, pixelRatio: this.pixelRatio }
      this.setPixelRatio(Math.max(1, this.pixelRatio * 0.75))
    } else {
      this.trial = null
    }
  }

  private setPixelRatio(pixelRatio: number) {
    const { width, height } = this.stage.layout
    this.pixelRatio = pixelRatio
    this.canvas.width = Math.round(width * pixelRatio)
    this.canvas.height = Math.round(height * pixelRatio)
  }

  private useStage(stage: Stage) {
    this.stage = stage
    this.setView('mirror', stage.mirrorView)
    this.setPixelRatio(stage.pixelRatio)
    this.paces = []
    this.trial = null
    this.settled = false
    this.frames = 0 // the next frame redraws the river, whose picture is new and empty
  }

  /** A volley as the ball lands, then rockets for as long as the site takes to open. */
  private planFireworks(landing: number) {
    const { width, height, wide } = this.stage.layout
    const add = (bursts: number, x: number, y: number) => {
      const type = [0, 0, 1, 2, 3][Math.floor(Math.random() * 5)]
      this.fireworks.push({
        bursts,
        x: x * width,
        y: y * height,
        hue: Math.random(),
        type,
        sparks: type === 1 ? 60 : type === 2 ? 90 : wide ? MAX_SPARKS : 84,
        turn: Math.random(),
        reach:
          Math.min(wide ? height * 0.78 : width * 1.05, 680) *
          between(0.75, 1.15),
      })
    }
    this.fireworks = []
    const volley = wide
      ? [
          [0.13, 0.27],
          [0.31, 0.13],
          [0.66, 0.15],
          [0.86, 0.24],
          [0.95, 0.46],
        ]
      : [
          [0.14, 0.28],
          [0.86, 0.17],
          [0.32, 0.11],
          [0.8, 0.38],
        ]
    for (const [x, y] of volley) add(landing, x, y)
    for (let launch = 0.45; launch < 12; launch += between(0.14, 0.36)) {
      add(
        landing + launch + CLIMB_SECONDS,
        between(0.05, 0.95),
        between(0.07, 0.42)
      )
    }
  }

  // ---- Drawing

  private setView(name: keyof Scene['views'], values: number[]) {
    const { gl } = this
    gl.bindBuffer(gl.UNIFORM_BUFFER, this.views[name])
    gl.bufferSubData(gl.UNIFORM_BUFFER, 0, new Float32Array(values))
  }

  private render(dt: number) {
    const { gl, still, stage } = this
    if (gl.isContextLost()) return
    const { layout } = stage
    const { radius } = layout
    this.frames++

    if (this.mode === FALLING && this.time - this.since >= FALL_SECONDS) {
      this.mode = LANDED
      this.since += FALL_SECONDS
    }
    const { mode } = this
    const since = Math.max(0, this.time - this.since)

    this.charge += (this.chargeTo - this.charge) * Math.min(1, dt * 6)
    this.wordsShown +=
      ((mode < FALLING ? 1 : 0) - this.wordsShown) * Math.min(1, dt * 8)
    const turning =
      mode === FALLING
        ? 2.4
        : mode === LANDED
        ? 0.9
        : mode === CHECKING
        ? 1.2
        : 0.22
    if (!still) this.spin = (this.spin + dt * turning) % (Math.PI * 2)

    // How far down the ball is: it gathers speed, then settles onto the roof.
    let fallen = mode === LANDED ? 1 : 0
    if (mode === FALLING) {
      const u = since / FALL_SECONDS
      fallen = u < 0.5 ? 2 * u * u : 1 - Math.pow(2 - 2 * u, 2.2) / 2
    }
    let x = layout.poleX
    let y = mix(layout.topY, layout.landY, fallen)
    let shake = 0
    let wrong = clamp(this.time - this.wrongAt, 0, 99)
    if (still) {
      // The same red ball and dark city, held rather than flickering.
      if (wrong < 1.4) wrong = 0.6
    } else {
      if (wrong < 1.1) {
        x += Math.sin(wrong * 26) * 9 * Math.exp(-wrong * 3.4)
        y +=
          Math.sin(Math.min(wrong, 0.5) * 2 * Math.PI) *
          16 *
          Math.exp(-wrong * 2)
      }
      if (mode === LANDED) {
        y -= Math.abs(Math.sin(since * 9)) * 10 * Math.exp(-since * 6)
        if (since < 0.5) shake = 7 * Math.exp(-since * 8)
      }
    }

    const time = still ? 8 : this.time
    const leadHue = (time * 0.5) % 1
    this.frame.set([
      layout.width,
      layout.height,
      time,
      this.wordsShown,
      x,
      y,
      radius,
      this.spin,
      layout.bankY,
      layout.poleX,
      layout.topY,
      mode,
      since,
      wrong,
      this.charge,
      leadHue,
      layout.poleX,
      layout.landY,
      layout.wide ? 1 : 0,
      0,
    ])
    for (let i = 0; i < MAX_RIPPLES; i++) {
      const ripple = still ? undefined : this.ripples[i]
      const age = ripple ? this.time - ripple.at : -1
      this.frame.set(
        ripple && age < 2.4 ? [...ripple.direction, age] : [0, 0, 1, -1],
        20 + i * 4
      )
    }
    gl.bindBuffer(gl.UNIFORM_BUFFER, this.frameBuffer)
    gl.bufferSubData(gl.UNIFORM_BUFFER, 0, this.frame)

    this.layBars(x, y, leadHue)
    gl.bindBuffer(gl.ARRAY_BUFFER, this.meshes.bars.buffer)
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.bars)

    const glowScale = 2 / (GLOW_SPAN * radius)
    this.setView('ball', [
      glowScale,
      -glowScale,
      -x * glowScale,
      y * glowScale,
      this.glow.raw.width / (GLOW_SPAN * radius),
    ])
    const nudge = () => (shake ? between(-shake, shake) : 0)
    this.setView('screen', [
      2 / layout.width,
      -2 / layout.height,
      -1 + (2 * nudge()) / layout.width,
      1 - (2 * nudge()) / layout.height,
      this.pixelRatio,
    ])

    this.drawGlow()
    if (still || this.frames % 2) {
      this.aim(stage.mirror, 'mirror')
      this.drawCity(since, fallen, y, true)
    }
    this.aim(null, 'screen')
    this.drawCity(since, fallen, y, false)
    this.drawForeground(since)
  }

  private aim(target: Target | null, view: keyof Scene['views']) {
    const { gl } = this
    gl.bindFramebuffer(gl.FRAMEBUFFER, target && target.framebuffer)
    gl.viewport(
      0,
      0,
      target ? target.width : this.canvas.width,
      target ? target.height : this.canvas.height
    )
    gl.bindBufferBase(gl.UNIFORM_BUFFER, 1, this.views[view])
  }

  private use(name: ShaderName): Program {
    const program = this.programs[name]
    this.gl.useProgram(program.program)
    return program
  }

  private bind(texture: WebGLTexture | null, unit = 0) {
    this.gl.activeTexture(this.gl.TEXTURE0 + unit)
    this.gl.bindTexture(this.gl.TEXTURE_2D, texture)
  }

  /** One rectangle, for the shaders that need no data of their own. */
  private quad() {
    this.gl.bindVertexArray(this.empty)
    this.gl.drawArrays(this.gl.TRIANGLE_STRIP, 0, 4)
  }

  private quads(mesh: Mesh, count = mesh.count) {
    this.gl.bindVertexArray(mesh.vao)
    this.gl.drawArraysInstanced(this.gl.TRIANGLE_STRIP, 0, 4, count)
  }

  private dots(mesh: Mesh, count = mesh.count) {
    this.gl.bindVertexArray(mesh.vao)
    this.gl.drawArrays(this.gl.POINTS, 0, count)
  }

  private drawGlow() {
    const { gl } = this
    const { raw, near, far } = this.glow
    this.aim(raw, 'ball')
    gl.clearColor(0, 0, 0, 0)
    gl.clear(gl.COLOR_BUFFER_BIT)
    this.drawBall()

    this.use('blur')
    gl.disable(gl.BLEND)
    for (const [from, to] of [
      [raw, near],
      [near, far],
    ]) {
      this.aim(to, 'ball')
      this.bind(from.texture)
      this.quad()
    }
    gl.enable(gl.BLEND)
  }

  private drawBall() {
    const { corners } = this.meshes
    this.use('core')
    this.quad()
    this.use('facets')
    this.gl.bindVertexArray(corners.vao)
    this.gl.drawArrays(this.gl.TRIANGLES, 0, corners.count)
  }

  /** Everything above the river, back to front. The reflection leaves out the fine detail. */
  private drawCity(
    since: number,
    fallen: number,
    ballY: number,
    reflection: boolean
  ) {
    const { gl, stage, mode, still } = this
    const { layout, city, letters } = stage
    const { width, bankY, radius, topY } = layout

    const sky = this.use('sky')
    gl.uniform4f(sky.uniform('rect'), -9, -9, width + 18, bankY + 10)
    this.bind(this.clouds)
    gl.disable(gl.BLEND)
    this.quad()
    gl.enable(gl.BLEND)

    if (!reflection) {
      this.use('points')
      this.dots(stage.points)
    }
    if (mode === LANDED && !still) this.drawFireworks()

    // Only the strip with buildings in it, not the empty sky in the rest of the picture.
    const art = this.use('image')
    const roofs =
      Math.max(0, Math.floor(bankY - layout.scale * 1160)) / layout.height
    this.bind(stage.art)
    this.drawSprite(
      art,
      {
        at: {
          x: 0,
          y: roofs * layout.height,
          w: width,
          h: (1 - roofs) * layout.height,
        },
        uv: { x: 0, y: roofs, w: 1, h: 1 - roofs },
      },
      1
    )

    const windows = this.use('windows')
    gl.uniform2f(windows.uniform('pane'), city.windowSize.w, city.windowSize.h)
    this.quads(stage.windows)
    this.use('pieces')
    this.quads(stage.pieces)

    const clock = this.use('clock')
    gl.uniform3f(
      clock.uniform('face'),
      city.clock.x,
      city.clock.y,
      city.clock.r
    )
    const wound =
      mode === LANDED ? 1 : mode === FALLING ? since / FALL_SECONDS : 0
    gl.uniform1f(clock.uniform('left'), clamp(1 - wound))
    this.quad()

    this.use('flecks')
    this.bind(stage.art)
    this.quads(this.meshes.flecks)

    if (mode === FALLING) {
      const trail = this.use('trail')
      gl.uniform1f(
        trail.uniform('reach'),
        Math.min(ballY - topY + radius, radius * 4)
      )
      this.quad()
    }

    const image = this.use('image')
    this.bind(stage.lettersTexture)
    if (letters.psfs)
      this.drawSprite(
        image,
        letters.psfs,
        this.time - this.wrongAt < 0.9 ? 0.2 : 1
      )
    if (letters.year) this.drawYear(image, letters.year, fallen)

    this.use('bars')
    this.quads(this.meshes.bars, this.barCount)

    this.drawBall()
    this.use('bloom')
    this.bind(this.glow.far.texture, 1)
    this.bind(this.glow.near.texture)
    this.quad()
    if (!reflection) {
      this.use('glints')
      this.quads(this.meshes.faces)
    }
  }

  private drawSprite(
    { uniform }: Program,
    { at, uv }: Sprite,
    opacity: number,
    shift = 0
  ) {
    const { gl } = this
    gl.uniform4f(uniform('rect'), at.x + shift, at.y, at.w, at.h)
    gl.uniform4f(uniform('uvRect'), uv.x, uv.y, uv.w, uv.h)
    gl.uniform1f(uniform('opacity'), opacity)
    this.quad()
  }

  private drawYear(
    image: Program,
    year: NonNullable<Lettering['year']>,
    fallen: number
  ) {
    if (this.mode === LANDED) return this.drawSprite(image, year.lit, 1)
    if (this.mode !== FALLING) return this.drawSprite(image, year.off, 1)
    this.drawSprite(image, year.blank, 1)
    const span = SIGN_YEAR - FIRST_YEAR
    const count = FIRST_YEAR + Math.min(span, Math.floor(fallen * (span + 0.5)))
    String(count)
      .split('')
      .forEach((digit, i) =>
        this.drawSprite(image, year.digits[Number(digit)], 1, i * year.step)
      )
  }

  private drawFireworks() {
    const { gl, time } = this
    const live = this.fireworks.filter(
      ({ bursts }) =>
        time > bursts - CLIMB_SECONDS && time < bursts + LONGEST_SPARK
    )
    const aimAt = (
      { uniform }: Program,
      { bursts, x, y, reach, hue, type, sparks, turn }: Firework
    ) => {
      gl.uniform4f(uniform('shell'), x, y, time - bursts, reach)
      gl.uniform4f(uniform('kind'), hue, type, sparks, turn)
    }

    const flash = this.use('flash')
    for (const firework of live) {
      const age = time - firework.bursts
      if (age < 0 || age > 0.6) continue
      aimAt(flash, firework)
      this.quad()
    }

    const sparks = this.use('sparks')
    gl.bindVertexArray(this.meshes.sparks.vao)
    for (const firework of live) {
      aimAt(sparks, firework)
      const count = time < firework.bursts ? 1 : firework.sparks
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, TRAIL_STEPS * 2, count)
    }
  }

  private drawForeground(since: number) {
    const { gl, stage, still } = this
    const { width, height, bankY, wide } = stage.layout

    const river = this.use('river')
    gl.uniform4f(
      river.uniform('rect'),
      -9,
      bankY,
      width + 18,
      height - bankY + 9
    )
    this.bind(stage.mirror.texture)
    gl.disable(gl.BLEND)
    this.quad()
    gl.enable(gl.BLEND)

    this.use('snow')
    this.dots(this.meshes.snow, wide ? 190 : 100)

    if (this.mode !== LANDED || still) return
    this.use('confetti')
    this.quads(this.meshes.confetti, wide ? 300 : 170)
    if (since < 1.1) {
      const burst = this.use('burst')
      gl.uniform4f(burst.uniform('rect'), -9, -9, width + 18, height + 18)
      this.quad()
    }
  }

  /** The pole, the fittings at either end of the ball, the lit roofline and the river wall. */
  private layBars(x: number, y: number, leadHue: number) {
    const {
      width,
      bankY,
      poleX,
      radius: r,
      panel,
      side,
      words,
    } = this.stage.layout
    this.barCount = 0
    const bar = (
      left: number,
      top: number,
      w: number,
      h: number,
      edge: number[],
      middle = edge,
      opacity = 1
    ) => {
      this.bars.set(
        [left, top, w, h, ...edge, opacity, ...middle],
        this.barCount++ * BAR_FLOATS
      )
    }
    const pole = (from: number, to: number, opacity = 1) =>
      bar(poleX - 2.5, from, 5, to - from, POLE_EDGE, POLE_MIDDLE, opacity)

    const foot = panel ? panel.y : bankY
    if (side) pole(-9, foot)
    else {
      // It fades where it would run through the words.
      const under = Math.min(foot, words.y + words.h)
      pole(-9, words.y)
      pole(words.y, under, 1 - this.wordsShown)
      pole(under, foot)
    }

    if (panel) {
      const color =
        this.mode === LANDED
          ? WHITE
          : this.mode === FALLING
          ? vivid(leadHue)
          : ROOF_OFF
      bar(panel.x, panel.y, panel.w, 2, color)
    }
    bar(-9, bankY - 1, width + 18, 1.2, WALL, WALL, 0.5)
    for (const end of [-1, 1]) {
      bar(
        x - r * 0.13,
        y + end * r * 1.02 - r * 0.05,
        r * 0.26,
        r * 0.1,
        FITTING
      )
      bar(
        x - r * 0.07,
        y + end * r * 1.1 - r * 0.05,
        r * 0.14,
        r * 0.1,
        FITTING_DARK
      )
    }
  }
}
