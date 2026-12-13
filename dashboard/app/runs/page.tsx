'use client';

import type { ReactElement } from 'react';
import { useBacklogs } from '../../features/backlogs';
import { RunsScreen } from '../../features/runs';

export default function RunsPage(): ReactElement {
  const { backlogs } = useBacklogs();
  return <RunsScreen backlogs={backlogs.map((backlog) => backlog.name)} />;
}
