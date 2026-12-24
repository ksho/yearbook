// Everything the scene needs that never changes with the size of the screen.

type Vec3 = [number, number, number]

const normalize = ([x, y, z]: Vec3): Vec3 => {
  const length = Math.hypot(x, y, z)
  return [x / length, y / length, z / length]
}

/** `count` groups of four numbers between 0 and 1. */
export function randoms(count: number): Float32Array {
  const data = new Float32Array(count * 4)
  for (let i = 0; i < data.length; i++) data[i] = Math.random()
  return data
}

/**
 * The ball: an icosahedron with every face split into 25, pushed out onto the sphere. That
 * is a geodesic, which is how the real one is built.
 *
 * `corners` is three rows a triangle (x, y, z, then its normal, seed and pick), `faces` one
 * (normal, seed, pick), for the glints.
 */
export function geodesicBall(split = 5): {
  corners: Float32Array
  faces: Float32Array
} {
  const p = (1 + Math.sqrt(5)) / 2
  const points: Vec3[] = [
    [-1, p, 0],
    [1, p, 0],
    [-1, -p, 0],
    [1, -p, 0],
    [0, -1, p],
    [0, 1, p],
    [0, -1, -p],
    [0, 1, -p],
    [p, 0, -1],
    [p, 0, 1],
    [-p, 0, -1],
    [-p, 0, 1],
  ]
  const sides: Vec3[] = [
    [0, 11, 5],
    [0, 5, 1],
    [0, 1, 7],
    [0, 7, 10],
    [0, 10, 11],
    [1, 5, 9],
    [5, 11, 4],
    [11, 10, 2],
    [10, 7, 6],
    [7, 1, 8],
    [3, 9, 4],
    [3, 4, 2],
    [3, 2, 6],
    [3, 6, 8],
    [3, 8, 9],
    [4, 9, 5],
    [2, 4, 11],
    [6, 2, 10],
    [8, 6, 7],
    [9, 8, 1],
  ]

  const corners: number[] = []
  const faces: number[] = []
  const addFace = (a: Vec3, b: Vec3, c: Vec3) => {
    const normal = normalize([
      a[0] + b[0] + c[0],
      a[1] + b[1] + c[1],
      a[2] + b[2] + c[2],
    ])
    const face = [...normal, Math.random(), Math.floor(Math.random() * 99)]
    for (const corner of [a, b, c]) corners.push(...corner, ...face)
    faces.push(...face)
  }

  for (const [a, b, c] of sides) {
    const at = (i: number, j: number) => {
      const along = (axis: number) =>
        points[a][axis] +
        ((points[b][axis] - points[a][axis]) * i +
          (points[c][axis] - points[a][axis]) * j) /
          split
      return normalize([along(0), along(1), along(2)])
    }
    for (let i = 0; i < split; i++) {
      for (let j = 0; j < split - i; j++) {
        addFace(at(i, j), at(i + 1, j), at(i, j + 1))
        if (j < split - i - 1)
          addFace(at(i + 1, j), at(i + 1, j + 1), at(i, j + 1))
      }
    }
  }
  return { corners: new Float32Array(corners), faces: new Float32Array(faces) }
}

/** Directions spread evenly round a sphere: x, y, z, hue, size. The first is the main glow. */
export function fleckDirections(count: number): Float32Array {
  const data = [0, 0, -1, 0, 1]
  for (let i = 0; i < count; i++) {
    const y = 1 - (2 * (i + 0.5)) / count
    const ring = Math.sqrt(1 - y * y)
    const turn = i * 2.39996 // the golden angle
    data.push(
      Math.cos(turn) * ring,
      y,
      Math.sin(turn) * ring,
      Math.random(),
      0.6 + 0.9 * Math.random()
    )
  }
  return new Float32Array(data)
}

export const CLOUD_WIDTH = 192
export const CLOUD_HEIGHT = 96

/** Five octaves of noise that tile sideways, faded out at the top and bottom. */
export function cloudNoise(): Uint8Array {
  const octaves = [0, 1, 2, 3, 4].map((octave) => {
    const cells = 3 << octave
    const rows = Math.ceil(cells * 1.7) + 1
    const lattice = new Float32Array(cells * rows)
    for (let i = 0; i < lattice.length; i++) lattice[i] = Math.random()
    return { cells, lattice, weight: 0.5 / (1 << octave) }
  })
  const smooth = (t: number) => t * t * (3 - 2 * t)
  const mix = (a: number, b: number, t: number) => a + (b - a) * t

  const pixels = new Uint8Array(CLOUD_WIDTH * CLOUD_HEIGHT)
  for (let y = 0; y < CLOUD_HEIGHT; y++) {
    const fade = Math.sin((Math.PI * y) / CLOUD_HEIGHT)
    for (let x = 0; x < CLOUD_WIDTH; x++) {
      let value = 0
      for (const { cells, lattice, weight } of octaves) {
        const fx = (x / CLOUD_WIDTH) * cells
        const fy = (y / CLOUD_HEIGHT) * cells * 1.7
        const ix = Math.floor(fx)
        const iy = Math.floor(fy)
        const right = (ix + 1) % cells
        const u = smooth(fx - ix)
        const at = (column: number, row: number) =>
          lattice[row * cells + column]
        value +=
          weight *
          mix(
            mix(at(ix, iy), at(right, iy), u),
            mix(at(ix, iy + 1), at(right, iy + 1), u),
            smooth(fy - iy)
          )
      }
      pixels[y * CLOUD_WIDTH + x] =
        255 * Math.min(1, Math.max(0, (value - 0.47) * 2.7)) * fade
    }
  }
  return pixels
}
