import { type ReactElement, type ReactNode, useState } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { queryDefaults } from '../../lib/query-defaults';

/** A fresh query cache for each render, with the defaults of the app. A failed query is not tried again, so a test sees its error at once. */
export function QueryWrapper({ children }: { children: ReactNode }): ReactElement {
  const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { ...queryDefaults, retry: false } } }));
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}
