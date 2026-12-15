import type { TestingModule } from '@nestjs/testing';
import type { LiveChange } from '../../live/change';
import { ERROR_CODES } from '../../contract/reasons/error-codes';
import { DocumentRepository } from '../../history/documents/document.repository';
import { writeRunState } from '../../history/run-state';
import { RunRepository } from '../../history/runs/run.repository';
import { storeRun } from '../../testing/store-run.spec-helpers';

/** The plan's own note of task b: an ordinary note, which a live wait of its run replaces and ending that wait restores. */
export const PLAN_NOTE = 'b passed review once';

/** Each step moves one subtask of the epic: b waits for the code host, a merges and frees b, b meets a limit, b resumes. */
export const SEQUENCE_STEPS = ['b waits for the host', 'a merges', 'b meets a limit', 'b resumes'] as const;

/** An epic of task a and task b, which depends on a, each with a running run; the epic has the key `key`. */
export async function seedTaskSequence(app: TestingModule, key: string) {
  const runs = app.get(RunRepository);
  const documents = app.get(DocumentRepository);
  const epic = await runs.begin(key, 'implement');
  await storeRun(runs, epic);
  await documents.putDocument(
    epic,
    'requirements',
    JSON.stringify({ prompt: 'x', plan: { items: ['x'], decision: 'approve' } }),
  );
  const task = (id: string, depends: string[], note?: string) => ({
    id,
    title: id,
    description: '',
    depends,
    files: [],
    proof: '',
    status: 'running',
    note,
  });
  await documents.putDocument(epic, 'subtasks', JSON.stringify([task('a', []), task('b', ['a'], PLAN_NOTE)]));
  const children = new Map<string, Awaited<ReturnType<RunRepository['openSubtask']>>>();
  for (const id of ['a', 'b']) {
    const child = await runs.openSubtask(`${key}-${id}`, epic.id, id);
    writeRunState(child, { status: 'running', currentStep: 'implement' });
    await storeRun(runs, child);
    children.set(id, child);
  }
  const moves: Record<(typeof SEQUENCE_STEPS)[number], () => string> = {
    'b waits for the host': () => {
      const reason = { code: ERROR_CODES.HOST_UNAVAILABLE, message: 'host down' };
      writeRunState(children.get('b')!, { status: 'waiting', currentStep: 'requirements', reason });
      return 'b';
    },
    'a merges': () => {
      const merged = { merged: { demo: { sha: 'abc', by: null, at: 'x', url: null } } };
      writeRunState(children.get('a')!, { status: 'done', currentStep: 'merge', merge: merged });
      return 'a';
    },
    'b meets a limit': () => {
      const reason = { code: ERROR_CODES.RUNTIME_LIMIT, message: 'limit' };
      writeRunState(children.get('b')!, { status: 'waiting', currentStep: 'implement', reason });
      return 'b';
    },
    'b resumes': () => {
      writeRunState(children.get('b')!, { status: 'running', currentStep: 'implement' });
      return 'b';
    },
  };
  return {
    /** Applies the step to its subtask run, stores it and gives the change a watcher gets. */
    async move(step: (typeof SEQUENCE_STEPS)[number]): Promise<LiveChange> {
      const id = moves[step]();
      await storeRun(runs, children.get(id)!);
      return { kind: 'run', key: `${key}-${id}`, columns: ['status', 'currentStep', 'stateReason', 'mergeOutcome'] };
    },
  };
}
