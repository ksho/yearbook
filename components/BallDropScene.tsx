import {
  RefObject,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type Ref,
} from 'react'
import styled from 'styled-components'

import type { BallDrop } from '../lib/ballDrop/engine'
import type { Look } from '../lib/ballDrop/types'

/** What the page can tell the scene. Every call is safe before it has loaded, or if it never does. */
export type BallDropHandle = Pick<
  BallDrop,
  'type' | 'check' | 'wrong' | 'drop' | 'reset'
>

interface IBallDropSceneProps {
  ref: Ref<BallDropHandle>
  look: Look
  /** The wordmark and field, which the ball hangs above and the windows dim behind. */
  words: RefObject<HTMLElement | null>
}

/** Room around the words that counts as behind them. */
const WORDS_MARGIN = 6

/**
 * The animated half of the passphrase page. The engine is its own download, fetched once the
 * page is up, so the field never waits for it. Until it is ready, and for good on a browser
 * without WebGL 2, this is transparent and the page's painted sky shows instead.
 */
const BallDropScene = ({ ref, look, words }: IBallDropSceneProps) => {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const scene = useRef<BallDrop | null>(null)
  const currentLook = useRef(look)
  const [ready, setReady] = useState(false)

  // A change that arrives while the scene is still loading is applied once it has.
  const missedChange = useRef(false)
  const rebuild = useCallback(() => {
    if (scene.current) scene.current.resize()
    else missedChange.current = true
  }, [])

  useImperativeHandle(
    ref,
    () => ({
      type: (length) => scene.current?.type(length),
      check: () => scene.current?.check(),
      wrong: () => scene.current?.wrong(),
      drop: () => scene.current?.drop() ?? 0,
      reset: () => scene.current?.reset(),
    }),
    []
  )

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return

    // Bumped to abandon whatever is still loading: on unmount, and when the GPU is lost.
    let attempt = 0

    const start = async () => {
      const mine = ++attempt
      const { createBallDrop } = await import('../lib/ballDrop/engine')
      if (mine !== attempt) return
      const created = await createBallDrop(canvas, {
        look: () => currentLook.current,
        reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches,
        words: () => {
          const box = words.current?.getBoundingClientRect()
          const origin = canvas.getBoundingClientRect()
          if (!box) return { x: 0, y: 0, w: 0, h: 0 }
          return {
            x: box.left - origin.left - WORDS_MARGIN,
            y: box.top - origin.top - WORDS_MARGIN,
            w: box.width + WORDS_MARGIN * 2,
            h: box.height + WORDS_MARGIN * 2,
          }
        },
      })
      if (mine !== attempt) {
        created?.destroy()
        return
      }
      scene.current = created
      if (missedChange.current) created?.resize()
      missedChange.current = false
      setReady(!!created)
    }

    const stop = () => {
      attempt++
      scene.current?.destroy()
      scene.current = null
      setReady(false)
    }
    // Decoration only, so a failure is logged and the page carries on without it.
    const tryStart = () => {
      start().catch((error) =>
        console.error('ball drop: could not start', error)
      )
    }

    // Phones take the GPU away from pages they have put aside, and hand it back later.
    const onLost = (event: Event) => {
      event.preventDefault()
      stop()
    }
    canvas.addEventListener('webglcontextlost', onLost)
    canvas.addEventListener('webglcontextrestored', tryStart)

    // Dragging a window edge reports every pixel; the city is only worth redrawing at rest.
    let settling: ReturnType<typeof setTimeout>
    let size = ''
    const observer = new ResizeObserver(() => {
      const next = `${canvas.clientWidth}x${canvas.clientHeight}`
      if (size && size !== next) {
        clearTimeout(settling)
        settling = setTimeout(rebuild, 120)
      }
      size = next
    })
    observer.observe(canvas)

    tryStart()
    return () => {
      canvas.removeEventListener('webglcontextlost', onLost)
      canvas.removeEventListener('webglcontextrestored', tryStart)
      observer.disconnect()
      clearTimeout(settling)
      stop()
    }
  }, [words, rebuild])

  useEffect(() => {
    if (currentLook.current === look) return
    currentLook.current = look
    rebuild()
  }, [look, rebuild])

  return <Canvas ref={canvasRef} $ready={ready} aria-hidden="true" />
}

const Canvas = styled.canvas<{ $ready: boolean }>`
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  opacity: ${({ $ready }) => ($ready ? 1 : 0)};
  transition: opacity 0.6s ease;
`

export default BallDropScene
