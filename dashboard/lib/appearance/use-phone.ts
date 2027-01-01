import useMediaQuery from '@mui/material/useMediaQuery';
import { PHONE_BELOW_PX } from '@contract/documents/run-files';

export { PHONE_BELOW_PX };

/** True below `PHONE_BELOW_PX`; false when the window cannot be measured. */
export function usePhone(): boolean {
  return useMediaQuery(`(max-width:${PHONE_BELOW_PX - 1}px)`, { noSsr: true });
}

/** True below 600 px, where a dialog fills the screen. Used only for a Dialog's `fullScreen`. */
export function useFullScreenDialog(): boolean {
  return useMediaQuery('(max-width:599px)', { noSsr: true });
}
