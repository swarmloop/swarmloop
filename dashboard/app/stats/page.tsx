'use client';

import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { AtAGlance, StatsSection } from '../../features/stats';

export default function StatsPage(): React.ReactElement {
  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 3, maxWidth: 1480 }}>
      <Typography variant="h5" component="h1">
        Stats
      </Typography>
      <AtAGlance />
      <StatsSection />
    </Box>
  );
}
