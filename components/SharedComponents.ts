import styled from 'styled-components';
import { MAIN_CONTENT_FRACTION, MAIN_CONTENT_MAX_WIDTH } from '../lib/viewport';

// Tachyons + styled-components -- https://medium.com/@jikkujose/tachyons-styled-components-pure-joy-6173d3888548

export const TopBar = styled.div`
  background-color: #3f06dd;
  height: 6px;
  width: 104vw;
`

export const Header = styled.div`
  display: flex;
  justify-content: space-between;
`;

export const LightSwitch = styled.div`
  display: flex;
  flex-direction: column;
  justify-content: center;
  font-size: 30px;
  margin: 6px;
  cursor: pointer;
`;

export const MainContentWrapper = styled.div`
  display: flex;
  /* flex-direction: column; */
  justify-content: center;
  margin: 6px;
  width: 100vw;

`;

// The album grid's server render estimates this element's width from the window size, using
// the same two numbers; see lib/viewport.ts.
export const MainContent = styled.div`
  width: ${MAIN_CONTENT_FRACTION * 100}%;
  max-width: ${MAIN_CONTENT_MAX_WIDTH}px;
  margin: 6px;

  @media (max-width: 768px) {
    flex-direction: column;
    width: 100vw;
  }
`;
