import '../styles/globals.css'
import type { AppProps } from 'next/app'

import Curtain from '../components/Curtain'

function MyApp({ Component, pageProps, router }: AppProps) {
  return <Curtain route={router.route} Component={Component} pageProps={pageProps} />
}

export default MyApp
