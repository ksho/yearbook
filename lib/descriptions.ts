// The words under each year on the home page, keyed by year, one string per paragraph.
export type Descriptions = Record<string, string[]>

// Reads descriptions.md: a `## 2025` heading for each year, then its paragraphs with a blank
// line between them. Markdown rather than JSON because it is prose, written by hand once a
// year, and a stray quote should not take every other year down with it. Nothing else in it is
// treated as Markdown. Order does not matter, and a year the page does not list is ignored.
export function parseDescriptions(markdown: string): Descriptions {
  // The capture group makes split() keep the years: [preamble, year, body, year, body, ...].
  const parts = markdown.replace(/\r\n/g, '\n').split(/^##[ \t]+(\d{4})[ \t]*$/m)

  const byYear: Descriptions = {}
  for (let i = 1; i < parts.length; i += 2) {
    byYear[parts[i]] = parts[i + 1]
      .split(/\n\s*\n/)
      .map((paragraph) => paragraph.trim())
      .filter(Boolean)
  }
  return byYear
}
