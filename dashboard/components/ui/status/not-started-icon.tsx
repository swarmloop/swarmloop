import type { ReactElement } from 'react';
import SvgIcon, { type SvgIconProps } from '@mui/material/SvgIcon';

/** The state icon of work that has not started: a hollow circle. */
export function NotStartedIcon(props: SvgIconProps): ReactElement {
  return (
    <SvgIcon {...props}>
      <circle cx="12" cy="12" r="8" fill="none" stroke="currentColor" strokeWidth="2" />
    </SvgIcon>
  );
}
