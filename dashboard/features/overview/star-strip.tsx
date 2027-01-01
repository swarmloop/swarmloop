import type { ReactElement } from 'react';
import Box from '@mui/material/Box';
import GlobalStyles from '@mui/material/GlobalStyles';
import IconButton from '@mui/material/IconButton';
import MuiLink from '@mui/material/Link';
import Typography from '@mui/material/Typography';
import CloseIcon from '@mui/icons-material/Close';
import type { OverviewScope } from '@contract/api';
import { TOP_STRIP_BORDER, TOP_STRIP_HEIGHT, TOP_STRIP_STYLES } from '../../lib/appearance/top-strip';
import { usePhone } from '../../lib/appearance/use-phone';
import { useNow } from '../../lib/format/use-now';
import { useSession } from '../shell';
import { showsStar, useStarAnswer } from './star-answer';

/** The star request above the header: one line that shows after a merge of the shown backlog until it is answered or put off. */
export function StarStrip({ scope }: { scope: OverviewScope | null }): ReactElement | null {
  const sourceUrl = useSession().data?.sourceUrl ?? null;
  const now = useNow();
  const { answer, follow, close } = useStarAnswer();
  const phone = usePhone();
  if (sourceUrl === null || scope === null || !showsStar(answer, scope.lastMergeAt, now)) return null;
  // The browser opens the link after the click; the link must stay in the document until then, so the answer waits a tick.
  const followAfterOpen = (): void => {
    window.setTimeout(follow, 0);
  };
  return (
    <>
      <GlobalStyles styles={TOP_STRIP_STYLES} />
      <Box
        component="section"
        aria-label="Star on GitHub"
        sx={{
          position: 'fixed',
          top: 0,
          left: 0,
          right: 0,
          zIndex: (theme) => theme.zIndex.drawer + 1,
          bgcolor: 'background.paper',
          borderBottom: TOP_STRIP_BORDER,
          borderColor: 'divider',
          boxSizing: 'content-box',
          height: TOP_STRIP_HEIGHT,
          display: 'flex',
          alignItems: 'center',
          gap: 2,
          pl: { xs: 2, md: 3 },
          pr: { xs: 2, md: 1.5 },
        }}
      >
        <Typography variant="body2">
          {phone ? 'Your task is merged.' : 'Your task is merged. If swarmloop helps you, give it a star.'}
        </Typography>
        <MuiLink
          variant="body2"
          href={sourceUrl}
          target="_blank"
          rel="noreferrer"
          onClick={followAfterOpen}
          onAuxClick={(event) => {
            if (event.button === 1) followAfterOpen();
          }}
          sx={{
            display: 'inline-flex',
            alignItems: 'center',
            fontWeight: 600,
            minHeight: { xs: 40, md: 'auto' },
            whiteSpace: 'nowrap',
          }}
        >
          Star on GitHub
        </MuiLink>
        <IconButton
          aria-label="Not now"
          onClick={() => close(Date.now())}
          sx={{ ml: 'auto', width: 40, height: 40, flexShrink: 0 }}
        >
          <CloseIcon fontSize="small" />
        </IconButton>
      </Box>
    </>
  );
}
