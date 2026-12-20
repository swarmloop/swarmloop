import type { ReactElement, ReactNode } from 'react';
import type { FlowView } from '@contract/api';

/** The door of the Brief & plan tab: its body is drawn by the page that mounts the run, because the brief feature imports the backlogs, which import the run. */
export function BriefTab({ flow, brief }: { flow: FlowView; brief?: (flow: FlowView) => ReactNode }): ReactElement {
  return <>{brief?.(flow)}</>;
}
