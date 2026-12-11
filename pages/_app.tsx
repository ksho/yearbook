import '../styles/globals.css'
import type { AppProps } from 'next/app'
import { useEffect } from 'react'

import { rememberViewport } from '../lib/viewport'

function MyApp({ Component, pageProps }: AppProps) {
  // Every page, so the album's server render knows the screen size; see lib/viewport.ts.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const onResize = () => {
      clearTimeout(timer)
      timer = setTimeout(rememberViewport, 500)
    }

    rememberViewport()
    window.addEventListener('resize', onResize)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('resize', onResize)
    }
  }, [])

  return <Component {...pageProps} />
}

export default MyApp
