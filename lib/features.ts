// Feature flags. Flipped here and shipped with a deploy -- deliberately not env vars, which
// on Vercel need a redeploy anyway and are easy to set in one environment and forget in
// another. A flag is for work that is merged but not ready to show the family.
//
// No `as const`: the values stay typed as boolean, so flipping one never changes what
// type-checks.
export const FEATURES = {
  // Camera and photo/video filters above each album's grid. Off: the album renders exactly
  // as before, with no filter bar. See components/AlbumFilters.tsx and lib/filters.ts.
  albumFilters: false,
}
