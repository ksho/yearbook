import styled from 'styled-components'
import { AlbumFilter, FacetOption, FilterFacets, isFiltered, MediaKind, NO_FILTER } from '../lib/filters'

interface IOwnProps {
  filter: AlbumFilter
  facets: FilterFacets
  onChange: (filter: AlbumFilter) => void
}

const KINDS: { kind: MediaKind; label: string }[] = [
  { kind: 'all', label: 'all' },
  { kind: 'photo', label: 'photos' },
  { kind: 'video', label: 'videos' },
]

// Sits beside the album title, in the header. Each control only appears when the album has something to
// choose between: a year with no clips gets no photo/video toggle, one shot on a single
// camera gets no camera picker, and one with no approved tags gets no tag picker. If none
// applies, nothing renders at all.
export default function AlbumFilters({ filter, facets, onChange }: IOwnProps) {
  if (!facets.showKinds && !facets.showCameras && !facets.showTags) return null

  return (
    <Bar role="group" aria-label="Filter this album">
      {facets.showKinds && (
        <Segments>
          {KINDS.map(({ kind, label }) => (
            <Pill
              key={kind}
              type="button"
              $active={filter.kind === kind}
              aria-pressed={filter.kind === kind}
              onClick={() => onChange({ ...filter, kind })}
            >
              {label} <Count>{facets.kinds[kind]}</Count>
            </Pill>
          ))}
        </Segments>
      )}

      {facets.showCameras && (
        <FacetSelect
          label="Camera"
          allLabel="all cameras"
          value={filter.camera}
          options={facets.cameras}
          onChange={(camera) => onChange({ ...filter, camera })}
        />
      )}

      {facets.showTags && (
        <FacetSelect
          label="Tag"
          allLabel="all tags"
          value={filter.tag}
          options={facets.tags}
          onChange={(tag) => onChange({ ...filter, tag })}
        />
      )}

      {isFiltered(filter) && (
        <Clear type="button" onClick={() => onChange(NO_FILTER)}>
          clear
        </Clear>
      )}
    </Bar>
  )
}

interface IFacetSelectProps {
  label: string
  allLabel: string
  value: string | null
  options: FacetOption[]
  onChange: (value: string | null) => void
}

function FacetSelect({ label, allLabel, value, options, onChange }: IFacetSelectProps) {
  return (
    <Select
      aria-label={label}
      value={value ?? ''}
      $active={value !== null}
      onChange={(e) => onChange(e.target.value || null)}
    >
      <option value="">{allLabel}</option>
      {options.map(({ value: option, count }) => (
        <option key={option} value={option}>
          {option} ({count})
        </option>
      ))}
    </Select>
  )
}

const Bar = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin: 6px;
  font-size: 12px;
  letter-spacing: 0.06em;
`

const Segments = styled.div`
  display: flex;
  gap: 4px;
`

// Matches the header's "play the year" button, with the accent marking the active choice.
const Pill = styled.button<{ $active: boolean }>`
  background: none;
  border: 1px solid ${({ $active, theme }) => ($active ? theme.accent : theme.text)};
  border-radius: 999px;
  color: ${({ $active, theme }) => ($active ? theme.accent : theme.text)};
  cursor: pointer;
  font: inherit;
  letter-spacing: inherit;
  opacity: ${({ $active }) => ($active ? 1 : 0.65)};
  padding: 5px 11px;
  transition: opacity 0.2s ease;
  white-space: nowrap;

  &:hover {
    opacity: 1;
  }
`

const Count = styled.span`
  opacity: 0.6;
  font-variant-numeric: tabular-nums;
`

const Select = styled.select<{ $active: boolean }>`
  /* The page background, not transparent: the open list inherits it, and a transparent
     select in dark mode drops down as light text on the OS's white menu. */
  background-color: ${({ theme }) => theme.body};
  border: 1px solid ${({ $active, theme }) => ($active ? theme.accent : theme.text)};
  border-radius: 999px;
  color: ${({ $active, theme }) => ($active ? theme.accent : theme.text)};
  cursor: pointer;
  font: inherit;
  letter-spacing: inherit;
  max-width: 100%;
  opacity: ${({ $active }) => ($active ? 1 : 0.65)};
  padding: 5px 10px;
  transition: opacity 0.2s ease;

  &:hover {
    opacity: 1;
  }
`

const Clear = styled.button`
  background: none;
  border: none;
  color: ${({ theme }) => theme.text};
  cursor: pointer;
  font: inherit;
  letter-spacing: inherit;
  opacity: 0.55;
  padding: 5px 4px;
  text-decoration: underline;

  &:hover {
    opacity: 1;
  }
`
