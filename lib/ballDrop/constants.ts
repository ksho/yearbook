// The numbers the page and the engine both need. Kept apart from engine.ts so the page can
// read them without pulling the engine into its first download.

/** How long the ball takes to come down, and how long the party runs before the site opens. */
export const FALL_SECONDS = 2.5
export const PARTY_SECONDS = 4

/** With reduced motion there is no fall: the city lights up and the site opens. */
export const STILL_SECONDS = 1.2
