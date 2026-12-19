import type { ReactElement, ReactNode } from 'react';
import Skeleton from '@mui/material/Skeleton';
import { StepLoadError } from '../../step-detail/parts';

/** The retry of a tab whose data comes with the page and has no read of its own. */
export function noRetry(): void {}

/** The skeleton of a tab, as tall as StepLoading. */
export function TabSkeleton({ label }: { label: string }): ReactElement {
  return <Skeleton variant="rounded" height={240} aria-label={label} sx={{ mt: 2 }} />;
}

/** The body of a tab: its skeleton while its first read is under way, its error with Retry when the read failed, else its content. */
export function TabBody({
  loading,
  error,
  retry,
  skeleton,
  children,
}: {
  loading: boolean;
  error: string | null;
  retry: () => void;
  skeleton: ReactElement;
  children: ReactNode;
}): ReactElement {
  if (error) {
    return <StepLoadError error={error} retry={retry} />;
  }
  return loading ? skeleton : <>{children}</>;
}
