'use client';

import { useEffect, useState } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppRouterCacheProvider } from '@mui/material-nextjs/v15-appRouter';
import CssBaseline from '@mui/material/CssBaseline';
import { ThemeProvider } from '@mui/material/styles';
import { theme } from '../lib/appearance/theme';
import { appStarted, reportRead } from '../lib/reads-busy';
import { queryDefaults } from '../lib/query-defaults';

export function ThemeRegistry({ children }: { children: React.ReactNode }): React.ReactElement {
  const [queries] = useState(() => new QueryClient({ defaultOptions: { queries: queryDefaults } }));
  // The children's effects have run by now: their queries are fetching and the live bridge has asked for its watches.
  useEffect(() => {
    const report = (): void => reportRead('queries', { level: queries.isFetching() });
    report();
    const unsubscribe = queries.getQueryCache().subscribe(report);
    appStarted();
    return () => {
      unsubscribe();
      reportRead('queries', { level: 0 });
    };
  }, [queries]);
  return (
    <AppRouterCacheProvider>
      <ThemeProvider theme={theme} defaultMode="system">
        <CssBaseline />
        <QueryClientProvider client={queries}>{children}</QueryClientProvider>
      </ThemeProvider>
    </AppRouterCacheProvider>
  );
}
