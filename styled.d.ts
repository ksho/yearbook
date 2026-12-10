import 'styled-components'
import { ThemeType } from './ThemeConfig'

// Teaches styled-components what `props.theme` holds, so components can read
// theme.accent / theme.railBackground without casting.
declare module 'styled-components' {
  // Has to stay an interface: declaration merging is how the augmentation works, and a
  // type alias can't merge.
  // eslint-disable-next-line @typescript-eslint/no-empty-object-type
  export interface DefaultTheme extends ThemeType {}
}
