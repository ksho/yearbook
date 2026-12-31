// The keywords the album filter may show. Anything not listed here never leaves the server.
//
// Lightroom keywords land in each year's private manifest.json (see readKeywords() in
// scripts/derive-sizes.mjs), and they hold whatever was typed in Lightroom: working
// shorthand, people's names, street addresses. indexPhotos() in lib/responsive.ts runs on
// the server and copies only approved keywords into the page, so adding one here is the
// decision to show it to everyone with the passphrase.
//
// Matching ignores case. The spelling here is what the filter displays.
export const APPROVED_TAGS: string[] = [
  'ang+karl',
  'Angela',
  'apartment skyline',
  'aquarium',
  'arno',
  'baking',
  'balloons',
  'baseball',
  'basketball',
  'beach',
  'birthday',
  'bok',
  'bonneville',
  'bridge',
  'broad street',
  'central park',
  'christmas',
  'cocktail',
  'coffee',
  'concert',
  'curalate',
  'dickinson square',
  'eagles',
  'family shot',
  'federal donuts',
  'fireworks',
  'first day of school',
  'fish',
  'florence',
  'florida',
  'follonica',
  'food',
  'gelato',
  'guitar',
  'habitat for humanity',
  'halloween',
  'henry',
  'hermans',
  'honeymoon',
  'ireland',
  'italy',
  'jack birthday',
  'jack',
  'Karl',
  'little island',
  'marathon',
  'monetate',
  'moon',
  'negroni',
  'new years eve',
  'night sky',
  'nyc',
  'obx',
  'old fashioned',
  'panorama',
  'philadelphia',
  'phillies',
  'philly10k',
  'playground',
  'pool',
  'portrait',
  'race',
  'reading viaduct',
  'recording',
  'rehearsal',
  'restaurant',
  'rome',
  'salamander',
  'san gimignano',
  'selinsgrove',
  'shoes',
  'siena',
  'skyline',
  'snow',
  'society hill towers',
  'solar eclipse',
  'st augustines',
  'storm',
  'sunset',
  'the dutch',
  'the two of us',
  'thirty madison',
  'threesixtyphive',
  'tuscany',
  'umphreys',
  'vacation',
  'venice',
  'villanova basketball',
  'villanova',
  'vinyl',
  'wedding',
  'x100',
  'x100v',
  'yards',
  'zoo',
]

const APPROVED_BY_LOWER = new Map(APPROVED_TAGS.map((tag) => [tag.toLowerCase(), tag]))

// A photo's keywords narrowed to the approved list, in the list's order and spelling.
export function approvedTags(keywords: string[] | undefined): string[] {
  if (!keywords?.length) return []

  const found = new Set<string>()
  for (const keyword of keywords) {
    const tag = APPROVED_BY_LOWER.get(keyword.trim().toLowerCase())
    if (tag) found.add(tag)
  }
  return APPROVED_TAGS.filter((tag) => found.has(tag))
}
