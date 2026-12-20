'use client';

import type { ReactElement } from 'react';
import { PartsTab } from '../../../../features/brief';
import { RunScreen } from '../../../../features/run';

/** The run page with its Brief & plan tab; a client file, because the tab body is a function that a server page cannot hand down. */
export function RunWithBrief({ runKey }: { runKey: string }): ReactElement {
  return <RunScreen runKey={runKey} brief={(flow) => <PartsTab flow={flow} />} />;
}
