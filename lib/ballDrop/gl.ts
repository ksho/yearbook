// The small amount of WebGL plumbing the scene needs.

import { SHADERS, type ShaderName } from './shaders'

export interface Program {
  program: WebGLProgram
  /** Uniform locations, looked up once. */
  uniform: (name: string) => WebGLUniformLocation | null
}

export type Programs = Record<ShaderName, Program>

/** A texture that can be drawn into. */
export interface Target {
  framebuffer: WebGLFramebuffer | null
  texture: WebGLTexture | null
  width: number
  height: number
}

const nextFrame = () =>
  new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))

/**
 * Compiles every shader at once and waits without blocking. Asking for a program's status
 * stalls the page until the driver has finished with it, which on a phone would freeze the
 * field someone is typing in, so nothing is asked until the driver says it is done.
 */
export async function compilePrograms(
  gl: WebGL2RenderingContext,
  blocks: string[]
): Promise<Programs | null> {
  const parallel = gl.getExtension('KHR_parallel_shader_compile')
  const names = Object.keys(SHADERS) as ShaderName[]

  const compile = (type: number, source: string) => {
    const shader = gl.createShader(type)
    if (!shader) return null
    gl.shaderSource(shader, source)
    gl.compileShader(shader)
    return shader
  }

  const pending = names.map((name) => {
    const program = gl.createProgram()
    const shaders = [
      compile(gl.VERTEX_SHADER, SHADERS[name].vert),
      compile(gl.FRAGMENT_SHADER, SHADERS[name].frag),
    ]
    for (const shader of shaders) if (shader) gl.attachShader(program, shader)
    gl.linkProgram(program)
    return { name, program, shaders }
  })

  if (parallel) {
    const done = () =>
      pending.every(({ program }) =>
        gl.getProgramParameter(program, parallel.COMPLETION_STATUS_KHR)
      )
    while (!gl.isContextLost() && !done()) await nextFrame()
  }

  const programs: Partial<Programs> = {}
  let ok = !gl.isContextLost()
  for (const { name, program, shaders } of pending) {
    if (ok && !gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const logs = shaders.map(
        (shader) => shader && gl.getShaderInfoLog(shader)
      )
      console.error(
        `ball drop: ${name} did not link`,
        gl.getProgramInfoLog(program),
        ...logs
      )
      ok = false
    }
    for (const shader of shaders) gl.deleteShader(shader)

    blocks.forEach((block, binding) => {
      const index = gl.getUniformBlockIndex(program, block)
      if (index !== gl.INVALID_INDEX)
        gl.uniformBlockBinding(program, index, binding)
    })

    const found: Record<string, WebGLUniformLocation | null> = {}
    programs[name] = {
      program,
      uniform: (uniform) => {
        if (!(uniform in found))
          found[uniform] = gl.getUniformLocation(program, uniform)
        return found[uniform]
      },
    }
  }

  if (ok) return programs as Programs
  for (const { program } of pending) gl.deleteProgram(program)
  return null
}

/**
 * Frees a group of GL objects together. The city is rebuilt on every resize, and textures
 * left to the garbage collector would pile up on the GPU long before it noticed.
 */
export class Pool {
  private readonly frees: (() => void)[] = []

  constructor(private readonly gl: WebGL2RenderingContext) {}

  texture(options: { repeatX?: boolean } = {}) {
    const { gl } = this
    const texture = gl.createTexture()
    gl.bindTexture(gl.TEXTURE_2D, texture)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(
      gl.TEXTURE_2D,
      gl.TEXTURE_WRAP_S,
      options.repeatX ? gl.REPEAT : gl.CLAMP_TO_EDGE
    )
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    this.frees.push(() => gl.deleteTexture(texture))
    return texture
  }

  /** Uploads a canvas, then empties it: the GPU has its own copy. */
  picture(canvas: HTMLCanvasElement) {
    const { gl } = this
    const texture = this.texture()
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, canvas)
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false)
    canvas.width = canvas.height = 0
    return texture
  }

  target(width: number, height: number): Target {
    const { gl } = this
    const w = Math.max(1, Math.round(width))
    const h = Math.max(1, Math.round(height))
    const texture = this.texture()
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, w, h)
    const framebuffer = gl.createFramebuffer()
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer)
    gl.framebufferTexture2D(
      gl.FRAMEBUFFER,
      gl.COLOR_ATTACHMENT0,
      gl.TEXTURE_2D,
      texture,
      0
    )
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    this.frees.push(() => gl.deleteFramebuffer(framebuffer))
    return { framebuffer, texture, width: w, height: h }
  }

  uniforms(floats: number) {
    const { gl } = this
    const buffer = gl.createBuffer()
    gl.bindBuffer(gl.UNIFORM_BUFFER, buffer)
    gl.bufferData(gl.UNIFORM_BUFFER, floats * 4, gl.DYNAMIC_DRAW)
    this.frees.push(() => gl.deleteBuffer(buffer))
    return buffer
  }

  /**
   * A buffer of interleaved floats, `sizes` giving each attribute's width in order. With
   * `perInstance` the attributes step once per copy drawn rather than once per corner.
   */
  mesh(data: Float32Array, sizes: number[], perInstance: boolean) {
    const { gl } = this
    const vao = gl.createVertexArray()
    const buffer = gl.createBuffer()
    const stride = sizes.reduce((sum, size) => sum + size, 0)
    gl.bindVertexArray(vao)
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW)
    let offset = 0
    sizes.forEach((size, location) => {
      gl.enableVertexAttribArray(location)
      gl.vertexAttribPointer(
        location,
        size,
        gl.FLOAT,
        false,
        stride * 4,
        offset * 4
      )
      if (perInstance) gl.vertexAttribDivisor(location, 1)
      offset += size
    })
    gl.bindVertexArray(null)
    this.frees.push(() => {
      gl.deleteVertexArray(vao)
      gl.deleteBuffer(buffer)
    })
    return { vao, buffer, count: data.length / stride }
  }

  free() {
    for (const free of this.frees) free()
    this.frees.length = 0
  }
}

export type Mesh = ReturnType<Pool['mesh']>
