import type { Repository } from 'typeorm';
import { storedState } from '../../run-state';
import type { RunEntity } from '../run.entity';
import { childLines } from './children';
import type { SubtaskOrders } from './subtask-orders';

/** The key, revision and state of every subtask of a run: what a pass of the parent sees. */
export async function subtaskFingerprint(
  runs: Repository<RunEntity>,
  subtaskOrders: SubtaskOrders,
  parent: RunEntity,
): Promise<string> {
  const lines = await childLines(runs, subtaskOrders, parent);
  const seen = lines.map((child) => [child.key, child.revision, storedState(child).state]);
  return JSON.stringify(seen.sort((a, b) => String(a[0]).localeCompare(String(b[0]))));
}
