import type { BacklogEventKind } from '../../contract/backlog/backlog';
import { backlogHarness } from './main/backlog.spec-helpers';

export type Harness = Awaited<ReturnType<typeof backlogHarness>>;

export async function withHarness(body: (harness: Harness) => Promise<void>): Promise<void> {
  const harness = await backlogHarness();
  try {
    await body(harness);
  } finally {
    await harness.scheduler().onModuleDestroy();
    await harness.db.close();
  }
}

export async function events(h: Harness, id: number, kind: BacklogEventKind) {
  return (await h.backlogs.events(id, 100)).filter((event) => event.kind === kind);
}
