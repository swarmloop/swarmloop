import 'reflect-metadata';
import { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { DocumentRepository } from '../../history/documents/document.repository';
import { FlowRepository } from '../../history/documents/flow.repository';
import { writeRunState } from '../../history/run-state';
import { RunRepository } from '../../history/runs/run.repository';
import { mergeHandoff } from '../../steps/shared/visits/handoff';
import { RunQueriesService } from './run-queries.service';
import { seededBoot } from '../runs-boot.spec-helpers';

const NOTE = 'rebased onto the epic after input merged';

/** A subtask waiting at checks, relaunched there by a rebase whose reason its handoff holds. */
async function relaunchedSubtask(app: Awaited<ReturnType<typeof seededBoot>>, key: string): Promise<void> {
  const runs = app.get(RunRepository);
  const parent = await runs.begin(`${key}-epic`, 'implement');
  const run = await runs.openSubtask(key, parent.id, 'a');
  await runs.change(key, (next) => writeRunState(next, { status: 'running', currentStep: 'checks' }));
  await app.get(DocumentRepository).putDocument(run, 'handoff', mergeHandoff(null, 'rebase', NOTE));
  const flows = app.get(FlowRepository);
  await flows.noteFlow(key, ['planning'], null);
  await flows.noteFlow(key, ['checks', 'ci'], 'checks', 'rebase');
}

describe('the run view of a rebased run', () => {
  it('shows one relaunch in the run page and the history, with its steps waiting to run', async () => {
    const app = await seededBoot(await mkdtemp(join(tmpdir(), 'swarmloop-relaunch-view-')));
    try {
      await relaunchedSubtask(app, 'proj-r1');
      const queries = app.get(RunQueriesService);
      const expected = {
        reason: 'Rebased onto the epic after input merged',
        phases: ['checks', 'ci'],
        steps: ['checks', 'commit', 'merge-request', 'pipeline'],
        open: true,
      };
      const flow = await queries.flow('proj-r1');
      expect(flow.relaunches).toEqual([expect.objectContaining(expected)]);
      const statuses = Object.fromEntries(flow.phases.flatMap((phase) => phase.steps).map((s) => [s.name, s.status]));
      expect(statuses).toMatchObject({ commit: 'idle', 'merge-request': 'idle', pipeline: 'idle' });
      expect(flow.returns).toEqual([]);
      const history = await queries.readHistory('proj-r1');
      expect(history.relaunches).toEqual([expect.objectContaining(expected)]);
      expect(history.launches).toHaveLength(2);
    } finally {
      await app.close();
    }
  });
});
