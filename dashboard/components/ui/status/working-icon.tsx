'use client';

import type { ReactElement } from 'react';
import { styled } from '@mui/material/styles';
import SvgIcon, { type SvgIconProps } from '@mui/material/SvgIcon';

const Pulsing = styled(SvgIcon)`
  animation: swarmloop-pulse 1.6s ease-in-out infinite;
  @media (prefers-reduced-motion: reduce) {
    animation: none;
  }
`;

/** The state icon of work in progress: a filled dot that pulses with the theme's swarmloop-pulse, or a still dashed circle; `large` draws the bigger dot of the lists. */
export function WorkingIcon({
  dashed = false,
  large = false,
  ...props
}: SvgIconProps & { dashed?: boolean; large?: boolean }): ReactElement {
  const Icon = dashed ? SvgIcon : Pulsing;
  return (
    <Icon {...props}>
      {dashed ? (
        <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" strokeWidth="2.5" strokeDasharray="3.5 3.5" />
      ) : (
        <circle cx="12" cy="12" r={large ? 8 : 5} fill="currentColor" />
      )}
    </Icon>
  );
}
