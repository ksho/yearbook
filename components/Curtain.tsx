import {
  ComponentType,
  createContext,
  startTransition,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'

/** How long the outgoing page has to fade once the next one is up behind it. */
export const LIFT_MS = 700

interface ICurtain {
  /** Keeps this page on screen from now on, even once the router has the next one. */
  hold: () => void
  /** Lets the next page through: at once if it has arrived, otherwise when it does. */
  release: () => void
  /** The next page is up behind this one, which should now fade out over LIFT_MS. */
  lifting: boolean
}

const CurtainContext = createContext<ICurtain>({
  hold: () => {},
  release: () => {},
  lifting: false,
})

export const useCurtain = () => useContext(CurtainContext)

interface IPage {
  route: string
  Component: ComponentType
  pageProps: object
}

/**
 * Shows the router's current page, and lets a page stay up while the next one loads. The
 * passphrase page needs it: the album list loads behind the ball drop, and the show runs until
 * the moment the list replaces it. A browser navigation cannot do that. The old page stops
 * moving while the new one is on its way, which froze the fireworks for over a second.
 */
const Curtain = ({ route, Component, pageProps }: IPage) => {
  const [held, setHeld] = useState<IPage | null>(null)
  const [released, setReleased] = useState(false)
  const [lifting, setLifting] = useState(false)

  const current = { route, Component, pageProps }
  // Noted in a layout effect because a page may hold itself in its own first effect, and a
  // child's effects run before its parent's.
  const latest = useRef(current)
  useLayoutEffect(() => {
    latest.current = { route, Component, pageProps }
  }, [route, Component, pageProps])

  const hold = useCallback(() => setHeld(latest.current), [])
  const release = useCallback(() => setReleased(true), [])

  // A transition, so that building a long page is done in slices between the show's frames.
  const arrived = !!held && held.route !== route
  useEffect(() => {
    if (arrived && released) startTransition(() => setLifting(true))
  }, [arrived, released])

  useEffect(() => {
    if (!lifting) return
    const timer = setTimeout(() => {
      setHeld(null)
      setReleased(false)
      setLifting(false)
    }, LIFT_MS)
    return () => clearTimeout(timer)
  }, [lifting])

  // The keys are what let React move a page from "current" to "held" without starting it over.
  const pages = !held ? [current] : lifting ? [held, current] : [held]
  const curtain = useMemo(
    () => ({ hold, release, lifting }),
    [hold, release, lifting]
  )

  return (
    <CurtainContext.Provider value={curtain}>
      {pages.map(({ route: key, Component: Page, pageProps: props }) => (
        <Page key={key} {...props} />
      ))}
    </CurtainContext.Provider>
  )
}

export default Curtain
