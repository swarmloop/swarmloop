import 'reflect-metadata';
import { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { DataSource } from 'typeorm';
import { DocumentRepository } from '../../history/documents/document.repository';
import { RunRepository } from '../../history/runs/run.repository';
import { VisitRepository } from '../../history/visits/visit.repository';
import type { LiveChange } from '../../live/change';
import { save, visit } from '../../testing/runs.spec-helpers';
import { storeRun } from '../../testing/store-run.spec-helpers';
import { seededBoot } from '../runs-boot.spec-helpers';
import { meterDatabase } from '../database-meter.spec-helpers';
import { layParts } from './flow-page';
import { FLOW_PARTS, partsTouched, type FlowPartName } from './flow-parts';
import { RunQueriesService } from './run-queries.service';

const KEY = 'proj-p1';
const touched = (...changes: LiveChange[]): FlowPartName[] =>
  FLOW_PARTS.filter((name) => partsTouched(changes).has(name));

describe('the parts of the run page a change touches', () => {
  it('rebuilds the parts that read a column a run write changed, and every part for a write of any column', () => {
    expect(touched({ kind: 'run', key: KEY, columns: ['mergeOutcome'] })).toEqual([
      'identity',
      'delivery',
      'brief',
      'tasks',
      'state',
      'metrics',
      'phases',
      'files',
    ]);
    expect(touched({ kind: 'run', key: KEY, columns: ['projects'] })).toEqual([
      'identity',
      'tasks',
      'state',
      'metrics',
      'phases',
      'launches',
      'files',
    ]);
  });

  it('rebuilds the parts that show a document kind, and none for a kind the page does not show', () => {
    expect(touched({ kind: 'document', key: KEY, document: 'instructions:implement' })).toEqual([]);
    expect(touched({ kind: 'document', key: KEY, document: 'merge_request' })).toEqual(['delivery']);
    expect(touched({ kind: 'document', key: KEY, document: 'review_residual' })).toEqual(['state', 'phases']);
    expect(touched({ kind: 'document', key: KEY, document: 'implement_log' })).toEqual([]);
  });

  it('rebuilds the parts that read the visits, loop rows, review rounds, checks, agents and the label', () => {
    expect(touched({ kind: 'visit', key: KEY, step: 'implement' })).toEqual([
      'tasks',
      'state',
      'metrics',
      'phases',
      'launches',
      'files',
    ]);
    expect(touched({ kind: 'document', key: KEY, document: 'plan_chat' })).toContain('files');
    expect(touched({ kind: 'loop', key: KEY })).toEqual(['phases']);
    expect(touched({ kind: 'status', key: KEY, step: 'code-review' })).toEqual(['phases']);
    expect(touched({ kind: 'check', key: KEY, step: 'checks' })).toEqual(['phases', 'files']);
    expect(touched({ kind: 'agent', key: KEY, step: 'implement' })).toEqual([
      'tasks',
      'metrics',
      'phases',
      'launches',
      'files',
    ]);
    expect(touched({ kind: 'label', key: KEY })).toEqual(['identity']);
  });

  it('rebuilds every part for a run that is gone, and the union of the parts of several changes', () => {
    expect(touched({ kind: 'removed', key: KEY })).toEqual([...FLOW_PARTS]);
    expect(touched({ kind: 'loop', key: KEY }, { kind: 'document', key: KEY, document: 'merge_request' })).toEqual([
      'delivery',
      'phases',
    ]);
  });
});

describe('the page built from the parts a change touches', () => {
  it('laid over the older page, equals a whole build, and reads no document the parts do not show', async () => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 0, 2));
    const app = await seededBoot(await mkdtemp(join(tmpdir(), 'swarmloop-flow-parts-')));
    try {
      const runs = app.get(RunRepository);
      const documents = app.get(DocumentRepository);
      const queries = app.get(RunQueriesService);
      const run = await save(runs, KEY, 'implement', 'running');
      for (const n of [1, 2, 3]) {
        await documents.putDocument(run, 'implement_log', `other document ${n}`);
      }
      await documents.putDocument(run, 'merge_request', 'https://host.test/mr/1');

      const changes: Array<[LiveChange, () => Promise<unknown>]> = [
        [
          { kind: 'document', key: KEY, document: 'merge_request' },
          () => documents.putDocument(run, 'merge_request', 'https://host.test/mr/2'),
        ],
        [
          { kind: 'visit', key: KEY, step: 'implement' },
          () => app.get(VisitRepository).finishVisit(run, visit('implement', 'done')),
        ],
        [
          { kind: 'run', key: KEY, columns: ['currentStep', 'status'] },
          async () => {
            run.currentStep = 'checks';
            await storeRun(runs, run);
          },
        ],
      ];
      for (const [change, apply] of changes) {
        const older = await queries.flow(KEY);
        await apply();
        const measured = await meterDatabase(app.get(DataSource)).measure(() =>
          queries.flowParts(KEY, partsTouched([change])),
        );
        expect(layParts(older, measured.result)).toEqual(await queries.flow(KEY));
        expect(measured.strings.filter((text) => text.startsWith('other document'))).toEqual([]);
      }
    } finally {
      now.mockRestore();
      await app.close();
    }
  });
});
