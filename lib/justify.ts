// Chooses where the album grid's rows break.
//
// The browser's own flex-wrap is greedy: it fills a row until the next photo does not fit,
// without looking ahead. When a portrait is followed by a landscape too wide to sit beside
// it, the portrait ends up alone on a row, and the row either crops it to a slice or leaves
// a gap. Breaking rows well means looking at the whole album at once, the way a typesetter
// breaks a paragraph into lines: try every place a row could end, and keep the set of
// breaks whose rows all come out closest to the target height.
//
// Only the breaks come from here. Within a row the CSS does the sizing -- every tile grows
// in proportion to its aspect ratio, so the row fills its width exactly at one shared
// height -- which means a row still fills perfectly if the container turns out a few pixels
// different from the width this was computed for.

export interface JustifiedRow {
  // Half-open range of item indexes: items[start] up to but not including items[end].
  start: number
  end: number
  // The row's height in px at the width it was computed for.
  height: number
  // True for the album's final row when it is short of a full row. It is laid out at the
  // target height rather than stretched to fill the width.
  ragged: boolean
}

export interface JustifyOptions {
  // Horizontal space each tile takes beyond its photo: its left plus right margin.
  gap: number
  // A row is never stretched taller than target x maxGrowth. A row that would need to be
  // -- only possible when there is no better way to break, e.g. an album of one portrait --
  // stops there and is centred.
  maxGrowth: number
  maxPerRow?: number
}

// Squared relative distance from the target height. Squaring makes two rows each 10% off
// cheaper than one row 20% off, which spreads the error out instead of piling it on one row.
const deviation = (height: number, target: number) => ((height - target) / target) ** 2

export function justifyRows(
  aspects: number[],
  width: number,
  target: number,
  { gap, maxGrowth, maxPerRow = 12 }: JustifyOptions
): JustifiedRow[] {
  const n = aspects.length
  if (!n || width <= 0 || target <= 0) return []

  // best[j]: the lowest total cost of laying out items[0..j). from[j]: where the last row
  // of that layout starts.
  const best = new Array<number>(n + 1).fill(Infinity)
  const from = new Array<number>(n + 1).fill(0)
  best[0] = 0

  for (let end = 1; end <= n; end++) {
    let aspectSum = 0

    for (let start = end - 1; start >= Math.max(0, end - maxPerRow); start--) {
      aspectSum += aspects[start]
      const count = end - start
      const room = width - gap * count
      if (room <= 0) break

      const height = room / aspectSum

      // The last row may be short: it sits at the target height, unstretched, so a row
      // that would need to grow costs nothing.
      const cost = end === n && height > target ? 0 : deviation(height, target)

      if (best[start] + cost < best[end]) {
        best[end] = best[start] + cost
        from[end] = start
      }

      // Every further item makes the row shorter still. Once it is this far under target
      // no longer row can win.
      if (height < target * 0.4) break
    }
  }

  const rows: JustifiedRow[] = []
  for (let end = n; end > 0; end = from[end]) {
    const start = from[end]
    let aspectSum = 0
    for (let i = start; i < end; i++) aspectSum += aspects[i]

    const natural = (width - gap * (end - start)) / aspectSum
    const ragged = end === n && natural > target
    const height = ragged ? target : Math.min(natural, target * maxGrowth)

    rows.push({ start, end, height, ragged })
  }

  return rows.reverse()
}
