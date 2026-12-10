'use client';

import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import Button from '@mui/material/Button';
import Link from 'next/link';
import { AtAGlance } from '../features/stats';
import { useLiveBridge } from '../features/shell';
import { usePhone } from '../lib/appearance/use-phone';
import { HOSTS } from './login/hosts';

/** The app bar (64 px) and the main area's vertical padding (24 px twice). */
const CHROME = '112px';

export default function HomePage(): React.ReactElement {
  const loaded = useLiveBridge((snapshot) => snapshot.loaded);
  // The same counts as the run list's switch, so a subtask is never counted on its own.
  const all = useLiveBridge((snapshot) => snapshot.counts.all);
  const empty = loaded && all === 0;
  const phone = usePhone();

  return (
    <Box
      sx={{
        display: 'flex',
        flexDirection: 'column',
        gap: 1,
        // From 900 px short content fills the viewport so the footer sits at its foot; the page grows with its parts and scrolls down, never clipped.
        ...(phone ? {} : { minHeight: `calc(100vh - ${CHROME})` }),
        typography: 'body2',
      }}
    >
      <Box component="header">
        <Typography variant="body2" component="h1" sx={{ fontWeight: 600 }}>
          Overview
        </Typography>
      </Box>
      <AtAGlance>
        {empty ? (
          <Box>
            <Typography variant="body2" color="text.secondary">
              No runs yet. New run, top right, starts one.
            </Typography>
            <Button component={Link} href="/connections" variant="outlined" size="small" sx={{ mt: 1 }}>
              {`Connect ${Object.values(HOSTS)
                .map((host) => host.label)
                .join(' or ')}`}
            </Button>
          </Box>
        ) : null}
      </AtAGlance>
    </Box>
  );
}
