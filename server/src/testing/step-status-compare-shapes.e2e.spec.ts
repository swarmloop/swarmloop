import 'reflect-metadata';
import { DataSource } from 'typeorm';
import {
  insertKilledVisit,
  insertRun,
  migrate,
  migrateVerdicts,
  migrateWaited,
  seedPassed,
  seedRetiredDecision,
  seedRuledOut,
  seedReturns,
  seedReviewerDocs,
} from '../history/migrations/postgres/step-statuses.spec-helpers';
import { createFlowHarness } from './flow-harness';
import { classified, compareAt, type Event, type Flow } from './step-status-compare.spec-helpers';

/**
 * TEMPORARY: switch-server deletes this spec. It seeds the shapes the status migrations must read (a ruled-out reviewer,
 * visits that sent work back or only waited, reviewers shown from documents, passed steps, and an old interrupted reviewer
 * visit), runs both migrations on them, and reads each run both ways: the run page today and the migrated rows.
 */
describe('migrated step statuses of each seeded shape, against what the run page shows today', () => {
  let flow: Flow | undefined;

  afterEach(async () => {
    await flow?.close();
    flow = undefined;
  });

  it('each shape reads the same today and from the migrated rows, with only the named differences', async () => {
    flow = await createFlowHarness('SHAPES-1', {});
    const data = flow.app.app.get(DataSource);
    await seedRuledOut(data);
    await seedReturns(data);
    await seedReviewerDocs(data);
    await seedPassed(data);
    await seedRetiredDecision(data);
    const oldWaited = await insertRun(data, 'old-waited', 'waiting', 'code-review');
    await insertKilledVisit(data, oldWaited, 'code-review-code', 'process died');
    await migrate(data);
    await migrateWaited(data);
    await migrateVerdicts(data);

    const events: Event[] = [];
    for (const key of [
      'ruled-out',
      'returns',
      'reviewer-docs',
      'retired-only',
      'passed-running',
      'passed-done',
      'passed-stopped',
      'passed-waiting',
      'passed-failed',
      'old-waited',
    ]) {
      events.push(await compareAt(flow, key, key));
    }

    const bar = (from: string, to: string) => `bar ${from} -> ${to}`;
    const running = '{"done":9,"running":1,"waiting":3,"blocked":0}';
    const idle = '{"done":9,"running":0,"waiting":4,"blocked":0}';
    const stored = '{"done":8,"running":1,"waiting":4,"blocked":0}';
    const storedIdle = '{"done":8,"running":0,"waiting":5,"blocked":0}';
    expect(classified(events)).toEqual([
      `old-waited | barFromStatuses | ${bar(running, idle)}`,
      `passed-failed | barFromStatuses | ${bar('{"done":6,"running":1,"waiting":6,"blocked":0}', '{"done":6,"running":0,"waiting":6,"blocked":1}')}`,
      'passed-running | loopWaitNotReturned | board checks returned -> done',
      'passed-running | reviewSkippedWithoutVerdict | board code-review returned -> idle',
      'passed-running | waitedReadsWaited | visit checks returned -> waiting',
      `passed-stopped | barFromStatuses | ${bar(stored, storedIdle)}`,
      `passed-waiting | barFromStatuses | ${bar(stored, storedIdle)}`,
      'returns | reportReturnOnlySentBack | board code-review returned -> waiting',
      'returns | waitedReadsWaited | board code-review-performance done -> waiting',
      'returns | waitedReadsWaited | board code-review-requirements returned -> waiting',
      'returns | waitedReadsWaited | board commit done -> waiting',
      'returns | waitedReadsWaited | visit checks returned -> waiting',
      'returns | waitedReadsWaited | visit code-review returned -> waiting',
      'returns | waitedReadsWaited | visit code-review-performance done -> waiting',
      'returns | waitedReadsWaited | visit code-review-requirements returned -> waiting',
      'returns | waitedReadsWaited | visit commit done -> waiting',
      'reviewer-docs | codeReviewOnlySentBack | visit code-review returned -> done',
      'reviewer-docs | reportReturnOnlySentBack | board code-review returned -> done',
      'ruled-out | reviewSkippedWithoutVerdict | board code-review returned -> idle',
    ]);
  });
});
