import type { Repository } from 'typeorm';
import type { DocumentRepository } from '../../documents/document.repository';
import { storedState } from '../../run-state';
import type { RunEntity } from '../run.entity';
import { childLines } from './children';

/** The key, revision and state of every subtask of a run: what a pass of the parent sees. */
export async function subtaskFingerprint(
  runs: Repository<RunEntity>,
  documentRepository: DocumentRepository,
  parent: RunEntity,
): Promise<string> {
  const lines = await childLines(runs, documentRepository, parent);
  const seen = lines.map((child) => [child.key, child.revision, storedState(child).state]);
  return JSON.stringify(seen.sort((a, b) => String(a[0]).localeCompare(String(b[0]))));
}
