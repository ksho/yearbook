import '../styles/Home.module.css'

import { FormEvent, useCallback, useEffect, useRef, useState } from 'react'
import type { GetServerSidePropsContext } from 'next'
import Head from 'next/head'
import styled, { ThemeProvider, css, keyframes } from 'styled-components'

import { darkTheme, GlobalStyles } from '../ThemeConfig'
import BallDropScene, { type BallDropHandle } from '../components/BallDropScene'
import type { Look } from '../lib/ballDrop/types'
import { FEATURES } from '../lib/features'
import { gateDisabled, safeNextPath } from '../lib/gate'

interface IEnterProps {
  nextPath: string
  look: Look
}

const DEFAULT_LOOK: Look = { side: false, yearPanel: true }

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
  if (gateDisabled()) {
    return { redirect: { destination, permanent: false } }
  }

  // The comparison buttons keep their state in the address, so a reload keeps the look, a link
  // shares it, and the server's first paint already has the field in the right place.
  const look = { ...DEFAULT_LOOK }
  if (FEATURES.ballDropToggles) {
    if (context.query.side) look.side = context.query.side === '1'
    if (context.query.year) look.yearPanel = context.query.year === '1'
  }

  return { props: { nextPath: destination, look } }
}

// Purely a courtesy to whoever is fumbling the phrase from memory -- it slows the typing, not
// an attacker, who would skip the page entirely. The real limit is the 600ms floor in
// pages/api/gate.ts.
const COOLDOWN_AFTER_FAILURES = 5
const COOLDOWN_MS = 30000

const Enter = ({ nextPath, look: initialLook }: IEnterProps) => {
  const [value, setValue] = useState('')
  const [checking, setChecking] = useState(false)
  const [failed, setFailed] = useState(false)
  const [shake, setShake] = useState(false)
  const [lockedUntil, setLockedUntil] = useState(0)
  const [now, setNow] = useState(0)
  const [dropping, setDropping] = useState(false)
  const [look, setLook] = useState(initialLook)

  const failures = useRef(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const wordsRef = useRef<HTMLDivElement>(null)
  const scene = useRef<BallDropHandle>(null)
  const showSeconds = useRef(0)
  const leaving = useRef(false)

  // A full navigation, not router.push: the proxy has to see the new cookie, and it only gets
  // a say on a real request. Once only: asking again cancels the request already on its way,
  // so impatient tapping would hold the site back.
  const leave = useCallback(() => {
    if (leaving.current) return
    leaving.current = true
    window.location.assign(nextPath)
  }, [nextPath])

  // The phrase was right and the ball is on its way down. The site opens when the show is over,
  // or at the first tap or key. A timer rather than the scene's own frames decides that, so
  // nothing about the animation can keep anyone out.
  useEffect(() => {
    if (!dropping) return

    prefetchPage(nextPath)
    const timer = setTimeout(leave, showSeconds.current * 1000)
    const skip = (event: Event) => {
      // Not the Enter that submitted the phrase, still held down.
      if (!(event as KeyboardEvent).repeat) leave()
    }
    window.addEventListener('pointerdown', skip)
    window.addEventListener('keydown', skip)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('pointerdown', skip)
      window.removeEventListener('keydown', skip)
    }
  }, [dropping, leave, nextPath])

  // Coming back with the browser's back button can restore this page exactly as it was left:
  // ball down, field gone. Start it over.
  useEffect(() => {
    const onShow = (event: PageTransitionEvent) => {
      if (!event.persisted) return
      leaving.current = false
      setDropping(false)
      setChecking(false)
      setFailed(false)
      setValue('')
      scene.current?.reset()
    }
    window.addEventListener('pageshow', onShow)
    return () => window.removeEventListener('pageshow', onShow)
  }, [])

  const toggleLook = (key: keyof Look) => {
    const next = { ...look, [key]: !look[key] }
    setLook(next)
    const url = new URL(window.location.href)
    url.searchParams.set('side', next.side ? '1' : '0')
    url.searchParams.set('year', next.yearPanel ? '1' : '0')
    window.history.replaceState(window.history.state, '', url)
  }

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
      showSeconds.current = scene.current?.drop() ?? 0
      if (showSeconds.current) {
        // Puts a phone's keyboard away, so the ball does not land behind it.
        inputRef.current?.blur()
        setDropping(true)
      } else leave()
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

      <Page>
        <BallDropScene ref={scene} look={look} words={wordsRef} />

        <Words ref={wordsRef} $side={look.side} $gone={dropping}>
          <Wordmark>yearbooks</Wordmark>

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
        </Words>

        {dropping ? (
          <Skip type="button">tap to skip</Skip>
        ) : (
          FEATURES.ballDropToggles && (
            <Toggles>
              <Toggle
                type="button"
                className="wide-only"
                aria-pressed={look.side}
                onClick={() => toggleLook('side')}
              >
                field to the side
              </Toggle>
              <Toggle
                type="button"
                aria-pressed={look.yearPanel}
                onClick={() => toggleLook('yearPanel')}
              >
                year sign
              </Toggle>
            </Toggles>
          )
        )}
      </Page>
    </ThemeProvider>
  )
}

/**
 * Fetches the next page while the ball is falling, so it is there when the show ends. Only
 * Chrome's speculation rules can do this for a page that must not be cached; elsewhere it
 * loads afterwards, as it always did.
 */
function prefetchPage(path: string) {
  if (!HTMLScriptElement.supports?.('speculationrules')) return
  const rules = document.createElement('script')
  rules.type = 'speculationrules'
  rules.textContent = JSON.stringify({
    prefetch: [{ source: 'list', urls: [path], eagerness: 'immediate' }],
  })
  document.head.append(rules)
}

/* Where lib/ballDrop/layout.ts switches to the full skyline: a wide window, or a phone on its
   side. Keep the two in step. */
const WIDE = '@media (min-width: 900px), (max-height: 519px) and (min-aspect-ratio: 6/5)'
const SHORT = '@media (max-height: 519px) and (min-aspect-ratio: 6/5)'

/* Paints a plain version of the sky and river in the first HTML, in the colours and places the
   scene uses, so the page arrives finished and the city fades in over it. */
const Page = styled.div`
  position: fixed;
  inset: 0;
  overflow: hidden;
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
   ball, or, beside it, in the open sky above the tallest building. The sums mirror radius,
   topY and bankY in lib/ballDrop/layout.ts, and a change to one needs the other. */
const Words = styled.div<{ $side: boolean; $gone: boolean }>`
  position: absolute;
  left: 50%;
  top: calc(2 * min(23.5vw, 15%) + 4.5% + 22px);
  width: min(320px, calc(100vw - 72px));
  transform: translateX(-50%);
  text-align: center;
  transition: opacity 0.35s ease, visibility 0.35s;

  ${WIDE} {
    top: calc(2 * min(23.5vw, 16.5%) + 5.5% + 26px);
    ${({ $side }) =>
      $side &&
      css`
        left: 27%;
        top: auto;
        bottom: calc(50% + max(56px, 12%) + 22px);
      `}
  }

  ${SHORT} {
    left: 27%;
    top: 10%;
    bottom: auto;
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

/* Both sit on the river, clear of a phone's home bar. */
const onTheRiver = css`
  position: absolute;
  left: 50%;
  bottom: max(8px, env(safe-area-inset-bottom));
  transform: translateX(-50%);
`

const Toggles = styled.div`
  ${onTheRiver}
  display: flex;
  gap: 8px;

  /* Below this there is no room beside the ball, so the button would do nothing. */
  @media (max-width: 899px) {
    .wide-only {
      display: none;
    }
  }
`

const Toggle = styled.button`
  height: 44px;
  padding: 0 16px;
  border: 1px solid rgba(255, 255, 255, 0.3);
  border-radius: 22px;
  background: rgba(7, 3, 31, 0.7);
  color: ${({ theme }) => theme.text};
  font: inherit;
  font-size: 14px;
  white-space: nowrap;
  cursor: pointer;

  &[aria-pressed='true'] {
    background: ${({ theme }) => theme.text};
    color: ${NIGHT};
  }
`

const appear = keyframes`
  from { opacity: 0; }
`

/* The whole page skips while the ball is falling; this says so, and is what a keyboard or
   screen reader finds. */
const Skip = styled.button`
  ${onTheRiver}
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
