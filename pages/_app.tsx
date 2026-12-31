import '../styles/globals.css'
import type { AppProps } from 'next/app'
import { Analytics, type BeforeSendEvent } from '@vercel/analytics/next'

import Curtain from '../components/Curtain'

// Visitor counts, in the project's Analytics tab on Vercel. A shared photo's link ends in
// #photo= and its filename, and unguessable filenames are all that keep the public photos
// private, so an address is cut at the # before it is sent.
const dropHash = (event: BeforeSendEvent) => ({ ...event, url: event.url.split('#')[0] })

function MyApp({ Component, pageProps, router }: AppProps) {
  return (
    <>
      <Curtain route={router.route} Component={Component} pageProps={pageProps} />
      <Analytics beforeSend={dropHash} />
    </>
  )
}

export default MyApp
