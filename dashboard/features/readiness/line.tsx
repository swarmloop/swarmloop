'use client';

import type { ReactElement } from 'react';
import { ReadinessPanel } from './panel';
import { useReadiness } from './use-readiness';

/** Nothing while the report loads or every item is fine; the whole panel when an item warns or fails or the report cannot be read. */
export function ReadinessLine(): ReactElement | null {
  const { items, error, loading, refreshFailed } = useReadiness();
  if (loading || (error === null && !refreshFailed && items.every((item) => item.status === 'ok'))) {
    return null;
  }
  return <ReadinessPanel />;
}
