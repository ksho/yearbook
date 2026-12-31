import Link from 'next/link'
import { ReactNode } from 'react'
import styled from 'styled-components'

// [text](url), or [text](url "video") for a link that opens a clip.
const LINK = /\[([^\]]+)\]\(([^\s)]+)(?:\s+"(video)")?\)/g

// A year's description, with markdown links turned into real ones. Links are the only
// markdown it knows; everything else is shown exactly as written.
//
// A path on this site opens in place, anything else in a new tab. "video" is markdown's own
// title slot, used here to put a play mark in front of the link, since following one of those
// starts a clip with sound.
export default function DescriptionText({ text }: { text: string }) {
  const parts: ReactNode[] = []
  let end = 0

  for (const match of Array.from(text.matchAll(LINK))) {
    const [whole, label, href, video] = match
    const external = !href.startsWith('/')

    parts.push(text.slice(end, match.index))
    parts.push(
      <TextLink
        key={match.index}
        href={href}
        {...(external ? { target: '_blank', rel: 'noopener noreferrer' } : {})}
      >
        {video && <PlayMark role="img" aria-label="Video:">▶&#xFE0E;</PlayMark>}
        {label}
      </TextLink>
    )
    end = match.index + whole.length
  }

  parts.push(text.slice(end))
  return <>{parts}</>
}

const TextLink = styled(Link)`
    color: ${({ theme }) => theme.accent};
    text-decoration: underline;
    text-decoration-thickness: 1px;
    text-underline-offset: 3px;

    &:hover,
    &:focus-visible {
      text-decoration-thickness: 2px;
    }
`

const PlayMark = styled.span`
    /* Inline-block keeps the link's underline off the mark. */
    display: inline-block;
    margin-right: 5px;
    font-size: 0.8em;
`
