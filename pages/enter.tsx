import '../styles/Home.module.css'

import { FormEvent, useCallback, useEffect, useRef, useState } from 'react'
import type { GetServerSidePropsContext } from 'next'
import Head from 'next/head'
import Router from 'next/router'
import styled, { ThemeProvider, css, keyframes } from 'styled-components'

import { darkTheme, GlobalStyles } from '../ThemeConfig'
import BallDropScene, { type BallDropHandle } from '../components/BallDropScene'
import { LIFT_MS, useCurtain } from '../components/Curtain'
import { gateDisabled, safeNextPath } from '../lib/gate'

interface IEnterProps {
  nextPath: string
  replay: boolean
}

// The top of the painted night sky. The page behind it matches, so a phone's status bar and
// any overscroll stay part of the scene.
const NIGHT = '#03021a'
const nightTheme = { ...darkTheme, body: NIGHT, text: '#f1eefc' }

// Resolved on the server rather than read from router.query, so the destination is settled
// before the first paint -- this page has no other data to fetch, and an un-hydrated
// router.query would be empty on the first render.
export async function getServerSideProps(context: GetServerSidePropsContext) {
  const destination = safeNextPath(context.query.next)

  // With the gate switched off this page is a dead end -- a passphrase prompt guarding nothing.
  // Anyone sitting on it, or holding a link to it, gets sent on to where they were going.
  // Except to watch the ball drop again, which asks for nothing.
  const replay = !!context.query.replay
  if (gateDisabled() && !replay) {
    return { redirect: { destination, permanent: false } }
  }

  return { props: { nextPath: destination, replay } }
}

// Purely a courtesy to whoever is fumbling the phrase from memory -- it slows the typing, not
// an attacker, who would skip the page entirely. The real limit is the 600ms floor in
// pages/api/gate.ts.
const COOLDOWN_AFTER_FAILURES = 5
const COOLDOWN_MS = 30000

// Watching it again: a moment to take in the city before the ball drops.
const REPLAY_PAUSE_MS = 1100

// How long to wait for something that should have loaded by now: the scene on a replay, or the
// next page once the show is over.
const PATIENCE_MS = 8000

const Enter = ({ nextPath, replay }: IEnterProps) => {
  const [value, setValue] = useState('')
  const [checking, setChecking] = useState(false)
  const [failed, setFailed] = useState(false)
  const [shake, setShake] = useState(false)
  const [lockedUntil, setLockedUntil] = useState(0)
  const [now, setNow] = useState(0)
  const [dropping, setDropping] = useState(false)
  const [leaving, setLeaving] = useState(false)
  const [sceneWorks, setSceneWorks] = useState<boolean | null>(null) // null until it is known

  const failures = useRef(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const wordsRef = useRef<HTMLDivElement>(null)
  const scene = useRef<BallDropHandle>(null)
  const showSeconds = useRef(0)
  const requested = useRef(false)
  const { hold, release, lifting } = useCurtain()

  // Fetches the next page behind the show, so it is there to swap in when the show ends. The
  // browser never leaves this page for it: that freezes the last frame until the new page is
  // drawn, over a second in Safari. The proxy still has its say, because the page's data is a
  // real request that carries the new cookie. `replace`, because the back button has no use for
  // this page once it has been passed.
  const loadNextPage = useCallback(() => {
    if (requested.current) return
    requested.current = true
    hold()
    // If it fails, the router loads the page the ordinary way, and so does the timer below.
    Router.replace(nextPath).catch(() => {})
  }, [hold, nextPath])

  const leave = useCallback(() => setLeaving(true), [])

  // The show is over. The next page comes through as soon as it is here, which is usually
  // already; until then the fireworks keep going. If it never comes, ask for it the plain way.
  useEffect(() => {
    if (!leaving || lifting) return

    release()
    const timer = setTimeout(() => window.location.replace(nextPath), PATIENCE_MS)
    return () => clearTimeout(timer)
  }, [leaving, lifting, release, nextPath])

  const drop = useCallback(() => {
    showSeconds.current = scene.current?.drop() ?? 0
    if (showSeconds.current) {
      // Puts a phone's keyboard away, so the ball does not land behind it.
      inputRef.current?.blur()
      setDropping(true)
    } else leave()
  }, [leave])

  // Opened from the album list to watch again. There is no phrase to wait for, so the ball
  // drops as soon as the scene is up.
  useEffect(() => {
    if (replay) loadNextPage()
  }, [replay, loadNextPage])

  useEffect(() => {
    if (!replay || dropping || leaving) return
    if (sceneWorks) scene.current?.check() // lights the city up
    const timer = sceneWorks
      ? setTimeout(drop, REPLAY_PAUSE_MS)
      : setTimeout(leave, sceneWorks === false ? 0 : PATIENCE_MS)
    return () => clearTimeout(timer)
  }, [replay, dropping, leaving, sceneWorks, drop, leave])

  // The ball is on its way down, and the site opens when the show is over. A timer rather than
  // the scene's own frames decides that, so nothing about the animation can keep anyone out.
  useEffect(() => {
    if (!dropping) return

    const timer = setTimeout(leave, showSeconds.current * 1000)
    return () => clearTimeout(timer)
  }, [dropping, leave])

  // Or it opens at the first tap or key.
  const skippable = (dropping || replay) && !leaving
  useEffect(() => {
    if (!skippable) return

    const skip = (event: Event) => {
      // Not the Enter that submitted the phrase, still held down.
      if (!(event as KeyboardEvent).repeat) leave()
    }
    window.addEventListener('pointerdown', skip)
    window.addEventListener('keydown', skip)
    return () => {
      window.removeEventListener('pointerdown', skip)
      window.removeEventListener('keydown', skip)
    }
  }, [skippable, leave])

  // Only after one of the fallbacks above has really left this page can the back button bring
  // it back as it was left, ball down and field gone. Start it over.
  useEffect(() => {
    const onShow = (event: PageTransitionEvent) => {
      if (event.persisted && requested.current) window.location.reload()
    }
    window.addEventListener('pageshow', onShow)
    return () => window.removeEventListener('pageshow', onShow)
  }, [])

  // Only ticks while a cooldown is running, and clears itself the moment one expires -- both
  // pieces of state go back to 0, which unlocks the field and stops the interval. `now` starts
  // at 0 so the first render matches the server's; reading the clock during render would be a
  // hydration mismatch.
  useEffect(() => {
    if (!lockedUntil) return

    const timer = setInterval(() => {
      const current = Date.now()

      if (current >= lockedUntil) {
        setLockedUntil(0)
        setNow(0)
      } else {
        setNow(current)
      }
    }, 500)

    return () => clearInterval(timer)
  }, [lockedUntil])

  const lockSecondsLeft = lockedUntil > now ? Math.ceil((lockedUntil - now) / 1000) : 0
  const locked = lockSecondsLeft > 0

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (checking || locked || !value) return

    setChecking(true)
    setFailed(false)
    scene.current?.check()

    let accepted = false
    try {
      const response = await fetch('/api/gate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passphrase: value }),
      })
      accepted = response.ok
    } catch {
      accepted = false
    }

    if (accepted) {
      loadNextPage()
      drop()
      return
    }

    scene.current?.wrong()

    failures.current += 1
    if (failures.current >= COOLDOWN_AFTER_FAILURES) {
      failures.current = 0
      // Both set together so the countdown has a sane `now` to subtract from on the very
      // first render after locking, rather than a placeholder reading "try again in 1800925000s".
      setLockedUntil(Date.now() + COOLDOWN_MS)
      setNow(Date.now())
    }

    setChecking(false)
    setValue('')
    setFailed(true)
    setShake(true)
    inputRef.current?.focus()
  }

  return (
    <ThemeProvider theme={nightTheme}>
      <GlobalStyles />
      <Head>
        <title>yearbooks</title>
        <meta name="robots" content="noindex, nofollow" />
        <meta name="theme-color" content={NIGHT} />
        {/* resizes-visual: a phone's keyboard covers the river instead of squashing the city. */}
        <meta
          name="viewport"
          content="width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-visual"
        />
      </Head>

      <Page $lifting={lifting}>
        <BallDropScene ref={scene} words={wordsRef} onReady={setSceneWorks} />

        <Words ref={wordsRef} $gone={dropping}>
          <Wordmark>yearbooks</Wordmark>

          {!replay && (
            <Form onSubmit={submit}>
              <Field $shake={shake} onAnimationEnd={() => setShake(false)}>
                <Input
                  ref={inputRef}
                  type="password"
                  name="passphrase"
                  // Lets a browser or password manager offer to remember it, which is what makes
                  // a six-month session plus the occasional re-entry painless.
                  autoComplete="current-password"
                  autoFocus
                  spellCheck={false}
                  disabled={checking || locked}
                  placeholder={locked ? `try again in ${lockSecondsLeft}s` : 'passphrase'}
                  value={value}
                  onChange={(event) => {
                    setValue(event.target.value)
                    scene.current?.type(event.target.value.length)
                  }}
                  aria-label="Passphrase"
                />
                {/* A real submit button, not decoration. A form whose only control is a text
                    field is at the mercy of the browser's implicit-submission rules; this makes
                    Enter unambiguous, and gives a thumb something to hit on a phone. */}
                <Go type="submit" disabled={checking || locked} aria-label="Continue">
                  {checking ? '…' : '↵'}
                </Go>
              </Field>

              <Note role="status">{failed ? "that's not it" : ''}</Note>
            </Form>
          )}
        </Words>

        {skippable && <Skip type="button">tap to skip</Skip>}
      </Page>
    </ThemeProvider>
  )
}

/* Where lib/ballDrop/layout.ts switches to the full skyline: a wide window, or a phone on its
   side. Keep the two in step. */
const WIDE = '@media (min-width: 900px), (max-height: 519px) and (min-aspect-ratio: 6/5)'
const SHORT = '@media (max-height: 519px) and (min-aspect-ratio: 6/5)'

/* Paints a plain version of the sky and river in the first HTML, in the colours and places the
   scene uses, so the page arrives finished and the city fades in over it. At the end the whole
   page fades out over the next one, already in place underneath. In vw, not right: 0, so the
   next page's scrollbar does not narrow it and have the city redrawn halfway through. */
const Page = styled.div<{ $lifting: boolean }>`
  position: fixed;
  inset: 0 auto 0 0;
  width: 100vw;
  z-index: 10;
  overflow: hidden;
  opacity: ${({ $lifting }) => ($lifting ? 0 : 1)};
  pointer-events: ${({ $lifting }) => ($lifting ? 'none' : 'auto')};
  transition: opacity ${LIFT_MS}ms ease;
  background: linear-gradient(
    ${NIGHT},
    #0f0a3f 26%,
    #2b1268 46%,
    #5c1f8c 62%,
    #a8357f 76%,
    #ff7a5e 88%,
    #07031f 88%
  );
`

/* The ball hangs from the top of the page, so the words are placed from there too: below the
   ball, or beside it on a phone turned on its side. The sums mirror radius and topY in
   lib/ballDrop/layout.ts, and a change to one needs the other. */
const Words = styled.div<{ $gone: boolean }>`
  position: absolute;
  left: 50%;
  top: calc(2 * min(23.5vw, 15%) + 4.5% + 22px);
  width: min(320px, calc(100vw - 72px));
  transform: translateX(-50%);
  text-align: center;
  transition: opacity 0.35s ease, visibility 0.35s;

  ${WIDE} {
    top: calc(2 * min(23.5vw, 16.5%) + 5.5% + 26px);
  }

  ${SHORT} {
    left: 27%;
    top: 10%;
  }

  ${({ $gone }) =>
    $gone &&
    css`
      opacity: 0;
      visibility: hidden;
    `}
`

const Wordmark = styled.h1`
  margin: 0 0 12px;
  /* Wider than the field on a big screen, so it is centred on it rather than started from it. */
  display: flex;
  justify-content: center;
  white-space: nowrap;
  font-size: clamp(38px, 6vw, 66px);
  line-height: 1.05;
  font-weight: 600;
  letter-spacing: -0.035em;
  color: ${({ theme }) => theme.text};
`

const Form = styled.form`
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
`

const nudge = keyframes`
  0%, 100% { transform: translateX(0); }
  20% { transform: translateX(-7px); }
  40% { transform: translateX(6px); }
  60% { transform: translateX(-4px); }
  80% { transform: translateX(2px); }
`

const Field = styled.div<{ $shake: boolean }>`
  position: relative;
  width: 100%;

  ${({ $shake }) =>
    $shake &&
    css`
      animation: ${nudge} 0.36s ease;
    `}
`

const Input = styled.input`
  width: 100%;
  background: transparent;
  border: none;
  border-bottom: 2px solid rgba(255, 255, 255, 0.35);
  border-radius: 0;
  color: ${({ theme }) => theme.text};
  font-family: inherit;
  font-size: 17px;
  text-align: center;
  height: 46px;
  padding: 0 44px;
  outline: none;
  caret-color: ${({ theme }) => theme.accent};
  transition: border-color 0.2s ease;

  &:focus {
    border-bottom-color: ${({ theme }) => theme.accent};
  }

  &::placeholder {
    color: ${({ theme }) => theme.text};
    opacity: 0.6;
  }

  &:disabled {
    opacity: 0.6;
  }
`

const Go = styled.button`
  position: absolute;
  right: 0;
  top: 0;
  width: 44px;
  height: 46px;
  background: none;
  border: none;
  padding: 0;
  color: ${({ theme }) => theme.text};
  font-family: inherit;
  font-size: 18px;
  line-height: 1;
  opacity: 0.8;
  cursor: pointer;
  transition: opacity 0.2s ease;

  &:hover:not(:disabled),
  &:focus-visible {
    opacity: 1;
  }

  &:disabled {
    cursor: default;
  }
`

/* Holds its line whether or not there is a message, so the field doesn't jump. */
const Note = styled.div`
  min-height: 20px;
  font-size: 14px;
  opacity: 0.85;
`

const appear = keyframes`
  from { opacity: 0; }
`

/* The whole page skips while the ball is falling; this says so, and is what a keyboard or
   screen reader finds. It sits on the river, clear of a phone's home bar. */
const Skip = styled.button`
  position: absolute;
  left: 50%;
  bottom: max(8px, env(safe-area-inset-bottom));
  transform: translateX(-50%);
  height: 44px;
  padding: 0 16px;
  border: none;
  background: none;
  color: ${({ theme }) => theme.text};
  font: inherit;
  font-size: 14px;
  cursor: pointer;
  opacity: 0.8;
  animation: ${appear} 0.5s ease 0.6s backwards;
`

export default Enter
