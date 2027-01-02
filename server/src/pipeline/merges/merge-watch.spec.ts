import 'reflect-metadata';
import { storeRun } from '../../testing/store-run.spec-helpers';
import { mkdirSync, mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import type { TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import type { Repository } from 'typeorm';
import { REASON } from '../../contract/states/run-state';
import { HostUnavailable } from '../../core/errors/swarmloop-error';
import { backgroundWork } from '../../core/runtime/background-work';
import { inOperation } from '../../core/runtime/operation';
import { DocumentRepository } from '../../history/documents/document.repository';
import { EventRepository } from '../../history/documents/event.repository';
import { RunEntity } from '../../history/entities';
import { RunRepository } from '../../history/runs/run.repository';
import { storedState, writeRunState } from '../../history/run-state';
import { MergeRequestLookup } from '../../steps/merge-request/lookup';
import { RepositoryAccess } from '../../steps/shared/git-work/repository-access';
import { renderMergeRequest } from '../../steps/merge-request/record';
import { boot } from '../../steps/prepare/prepare.step.spec-helpers';
import { countQueries } from '../../testing/query-count.spec-helpers';
import { MergeWatch } from './merge-watch';
import { ageRun, DAY_MS, seedRun } from '../lifecycle/workspace.spec-helpers';

type State =
  | { state: 'open' }
  | { state: 'merged'; sha: string | null; by: string | null; at: string }
  | { state: 'closed'; by: string | null; at: string };
type Answer = State | Error;

describe('MergeWatch', () => {
  let app: TestingModule;
  let answers: Map<string, Answer>;
  let reads: number;

  beforeEach(async () => {
    const swarm = join(mkdtempSync(join(tmpdir(), 'swarmloop-merge-watch-')), 'swarm');
    mkdirSync(swarm);
    app = await boot(swarm);
    answers = new Map();
    reads = 0;
    jest.spyOn(app.get(MergeRequestLookup), 'state').mockImplementation((_run, project, iid) => {
      reads += 1;
      const answer = answers.get(`${project}#${iid}`) ?? new Error('no answer');
      return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
    });
  });

  afterEach(async () => {
    await app.close();
  });

  const table = () => app.get<Repository<RunEntity>>(getRepositoryToken(RunEntity));
  const find = async (key: string) => (await app.get(RunRepository).findRun(key))!;

  /** A done run with one merge request per project. */
  async function doneRun(key: string, projects: string[], codeHost = 'github'): Promise<void> {
    await seedRun(app, key, 'done', 0);
    await table().update({ key }, { codeHost });
    const records = projects.map((project, index) => ({
      project,
      iid: index + 1,
      url: `https://github.com/${project}/pull/${index + 1}`,
      draft: false,
      summary: '',
    }));
    await app.get(DocumentRepository).putDocument(await find(key), 'merge_request', renderMergeRequest(records));
  }

  const merged = (by: string | null, sha = 'abc'): State => ({
    state: 'merged',
    sha,
    by,
    at: '2026-05-01T10:00:00Z',
  });

  it('turns a done run into merged with the sha, who merged it and when, whoever merged it', async () => {
    await doneRun('PROJ-1', ['acme/demo']);
    answers.set('acme/demo#1', merged('someone-else'));

    await app.get(MergeWatch).run();

    const run = await find('PROJ-1');
    expect(storedState(run).outcome).toBe('merged');
    expect(run.status).toBe('done');
    expect(JSON.parse(run.mergeOutcome!)).toEqual({
      merged: {
        'acme/demo': {
          sha: 'abc',
          by: 'someone-else',
          at: '2026-05-01T10:00:00Z',
          url: 'https://github.com/acme/demo/commit/abc',
        },
      },
    });
  });

  it('leaves the outcome a merge queue wrote while the watch asked the host, and tells nobody', async () => {
    await doneRun('PROJ-RACE', ['acme/demo']);
    const first = { merged: { 'acme/demo': { sha: 'first', by: 'swarmloop', at: '2026-05-01T09:59:00Z', url: null } } };
    jest.spyOn(app.get(MergeRequestLookup), 'state').mockImplementation(async () => {
      await app
        .get(RunRepository)
        .releaseUnmerged(await find('PROJ-RACE'), { status: 'done', doneAt: '2026-05-01T09:00:00Z', merge: first });
      return merged('someone-else', 'second');
    });

    await app.get(MergeWatch).run();

    expect(JSON.parse((await find('PROJ-RACE')).mergeOutcome!)).toEqual(first);
    expect(await app.get(EventRepository).listLoops((await find('PROJ-RACE')).id)).toEqual([]);
  });

  /** A done run whose requirements review marks `met` of its two requirements met. */
  async function reviewedRun(key: string, met = 1, project = 'acme/demo'): Promise<void> {
    await doneRun(key, [project]);
    const documents = app.get(DocumentRepository);
    const list = [
      { id: 'R1', text: 'one' },
      { id: 'R2', text: 'two' },
    ];
    const marks = list.map(({ id }, index) => ({ id, status: index < met ? 'met' : 'missing', note: id }));
    await documents.putDocument(await find(key), 'requirement_list', JSON.stringify(list));
    const review = { decision: 'ok', review: 'text', summary: [], requirements: marks };
    await documents.putDocument(await find(key), 'review_requirements_result', JSON.stringify(review));
  }

  it('stores the requirements its review marked met in the write that makes a run merged', async () => {
    await reviewedRun('PROJ-M');
    answers.set('acme/demo#1', merged('someone-else'));
    await app.get(MergeWatch).run();
    expect(await find('PROJ-M')).toMatchObject({ requirementsMet: 1, requirementsTotal: 2 });
  });

  it('settles the other runs when one merged run has a requirements review that cannot be read', async () => {
    await reviewedRun('PROJ-BAD');
    await app
      .get(DocumentRepository)
      .putDocument(await find('PROJ-BAD'), 'review_requirements_result', '{"decision":"?"}');
    await reviewedRun('PROJ-GOOD');
    answers.set('acme/demo#1', merged('someone-else'));

    await app.get(MergeWatch).run();

    expect(storedState(await find('PROJ-GOOD')).outcome).toBe('merged');
    expect(await find('PROJ-GOOD')).toMatchObject({ requirementsMet: 1, requirementsTotal: 2 });
    expect(storedState(await find('PROJ-BAD')).outcome).toBeNull();
  });

  it('stores no requirements for a run that was closed', async () => {
    await reviewedRun('PROJ-X');
    answers.set('acme/demo#1', { state: 'closed', by: null, at: '2026-05-01T10:00:00Z' });
    await app.get(MergeWatch).run();
    expect(storedState(await find('PROJ-X')).outcome).toBe('closed');
    expect(await find('PROJ-X')).toMatchObject({ requirementsMet: null, requirementsTotal: null });
  });

  it('does not settle a run merged while a repository is still publishing, and settles it once nothing is', async () => {
    await doneRun('PROJ-9', ['acme/demo']);
    answers.set('acme/demo#1', merged('someone-else'));
    const documents = app.get(DocumentRepository);
    await documents.putDocument(await find('PROJ-9'), 'delivery', 'demo published acme/demo\nweb publishing\n');

    await app.get(MergeWatch).run();
    expect(storedState(await find('PROJ-9')).outcome).toBeNull();

    await documents.putDocument(await find('PROJ-9'), 'delivery', 'demo published acme/demo\nweb read\n');
    await app.get(MergeWatch).run();
    expect(storedState(await find('PROJ-9')).outcome).toBe('merged');
  });

  it('links the merge commit on a GitLab host', async () => {
    await doneRun('PROJ-1G', ['group/demo'], 'gitlab');
    await app.get(DocumentRepository).putDocument(
      await find('PROJ-1G'),
      'merge_request',
      renderMergeRequest([
        {
          project: 'group/demo',
          iid: 1,
          url: 'https://gitlab.com/group/demo/-/merge_requests/1',
          draft: false,
          summary: '',
        },
      ]),
    );
    answers.set('group/demo#1', merged('ada'));

    await app.get(MergeWatch).run();

    const merge = JSON.parse((await find('PROJ-1G')).mergeOutcome!);
    expect(merge.merged['group/demo'].url).toBe('https://gitlab.com/group/demo/-/commit/abc');
  });

  it('turns a done run into closed when its merge request was closed without a merge', async () => {
    await doneRun('PROJ-2', ['acme/demo']);
    answers.set('acme/demo#1', { state: 'closed', by: 'grace', at: '2026-05-02T08:00:00Z' });

    await app.get(MergeWatch).run();

    const run = await find('PROJ-2');
    expect(storedState(run).outcome).toBe('closed');
    expect(JSON.parse(run.mergeOutcome!)).toEqual({
      closed: { repo: 'acme/demo', by: 'grace', at: '2026-05-02T08:00:00Z' },
    });
  });

  it('merges a two-repository run only when both are merged, and closes it when either is closed', async () => {
    await doneRun('PROJ-3', ['acme/api', 'acme/web']);
    answers.set('acme/api#1', merged('ada', 'a1'));
    answers.set('acme/web#2', { state: 'open' });

    await app.get(MergeWatch).run();
    expect(storedState(await find('PROJ-3'))).toMatchObject({ state: 'waiting', outcome: null });

    answers.set('acme/web#2', merged('ada', 'b2'));
    await app.get(MergeWatch).run();
    const run = await find('PROJ-3');
    expect(storedState(run).outcome).toBe('merged');
    expect(Object.keys(JSON.parse(run.mergeOutcome!).merged)).toEqual(['acme/api', 'acme/web']);

    await doneRun('PROJ-4', ['acme/api', 'acme/web']);
    answers.set('acme/api#1', merged('ada'));
    answers.set('acme/web#2', { state: 'closed', by: null, at: '2026-05-02T08:00:00Z' });
    await app.get(MergeWatch).run();
    expect(storedState(await find('PROJ-4')).outcome).toBe('closed');
  });

  it('keeps the run done with a note when the host fails, never fails it, and retries on the next pass', async () => {
    await doneRun('PROJ-5', ['acme/demo']);

    await app.get(MergeWatch).run();
    const noted = await find('PROJ-5');
    expect(noted.status).toBe('done');
    expect(noted.state).toBe('waiting');
    expect(JSON.parse(noted.stateReason!).code).toBe(REASON.mergeWatchUnavailable);

    await app.get(MergeWatch).run();
    expect((await find('PROJ-5')).revision).toBe(noted.revision);

    answers.set('acme/demo#1', merged('ada'));
    await app.get(MergeWatch).run();
    expect(storedState(await find('PROJ-5')).outcome).toBe('merged');
  });

  it('ends the pass at the first host that does not answer, so the tick is not held by the outage', async () => {
    await doneRun('PROJ-6', ['acme/demo']);
    await doneRun('PROJ-7', ['acme/other']);
    answers.set('acme/demo#1', new HostUnavailable('api.github.com', 'HTTP 503', '2026-11-12T10:05:00.000Z'));
    answers.set('acme/other#1', new HostUnavailable('api.github.com', 'HTTP 503', '2026-11-12T10:05:00.000Z'));

    await app.get(MergeWatch).run();

    expect(reads).toBe(1);
  });

  it('leaves a run without a code host done with the note', async () => {
    await doneRun('PROJ-6', ['acme/demo'], '');

    await app.get(MergeWatch).run();

    const run = await find('PROJ-6');
    expect(run.state).toBe('waiting');
    expect(JSON.parse(run.stateReason!).code).toBe(REASON.mergeWatchUnavailable);
  });

  it('stops reading a run after 30 days and keeps a note', async () => {
    await doneRun('PROJ-7', ['acme/demo']);
    answers.set('acme/demo#1', { state: 'open' });
    await app.get(MergeWatch).run();
    await table().update({ key: 'PROJ-7' }, { doneAt: new Date(Date.now() - 31 * DAY_MS).toISOString() });
    const before = reads;

    await app.get(MergeWatch).run();
    await app.get(MergeWatch).run();

    expect(reads).toBe(before);
    const run = await find('PROJ-7');
    expect(run.state).toBe('waiting');
    expect(JSON.parse(run.stateReason!).code).toBe(REASON.mergeWatchStopped);
  });

  it('keeps the original done time through a host that fails and recovers, so retention ages the run from it', async () => {
    await doneRun('PROJ-12', ['acme/demo']);
    await ageRun(app, 'PROJ-12', 'done', 40);
    const first = (await find('PROJ-12')).updatedAt;

    await app.get(MergeWatch).run();
    answers.set('acme/demo#1', { state: 'open' });
    await app.get(MergeWatch).run();
    answers.delete('acme/demo#1');
    await app.get(MergeWatch).run();

    expect((await find('PROJ-12')).doneAt).toBe(first);
  });

  it('counts the time to merge from when the run was first seen done, and does not touch runs that are not done', async () => {
    await doneRun('PROJ-8', ['acme/demo']);
    await ageRun(app, 'PROJ-8', 'done', 2);
    answers.set('acme/demo#1', { state: 'open' });
    await seedRun(app, 'PROJ-9', 'blocked', 0);

    await app.get(MergeWatch).run();

    const run = await find('PROJ-8');
    expect(Date.now() - Date.parse(run.doneAt!)).toBeGreaterThan(1.9 * DAY_MS);
    expect((await find('PROJ-9')).doneAt).toBeNull();
  });

  /** A run that is not done, with one merge request per project. */
  async function unfinishedRun(key: string, status: string, state: string, projects: string[]): Promise<void> {
    await doneRun(key, projects);
    await table().update({ key }, { status, state, doneAt: null, mergeOutcome: null });
  }

  const loops = async (key: string) => app.get(EventRepository).listLoops((await find(key)).id);

  /** The runs with these keys have the given read-only repositories; any other run has none. */
  async function markReadOnly(keys: string[], names: string[]): Promise<void> {
    const ids = new Set(await Promise.all(keys.map(async (key) => (await find(key)).id)));
    jest
      .spyOn(app.get(RepositoryAccess), 'readOnlyOfRuns')
      .mockImplementation((runs) =>
        Promise.resolve(new Map(runs.map((run): [number, string[]] => [run.id, ids.has(run.id) ? names : []]))),
      );
  }

  it('turns a stopped run whose only request was merged into done, merged, and says so in its history', async () => {
    await unfinishedRun('PROJ-10', 'failed', 'stopped', ['acme/demo']);
    answers.set('acme/demo#1', merged('queue'));

    await app.get(MergeWatch).run();

    const run = await find('PROJ-10');
    expect([run.status, run.state, storedState(run).outcome]).toEqual(['done', 'done', 'merged']);
    expect(Object.keys(JSON.parse(run.mergeOutcome!).merged)).toEqual(['acme/demo']);
    expect((await loops('PROJ-10')).map((loop) => [loop.counter, loop.reason])).toEqual([
      ['merge-watch', 'The merge request was merged on GitHub while the run was stopped; the run is done.'],
    ]);
  });

  it('leaves a blocked run with one request merged and one open as it is', async () => {
    await unfinishedRun('PROJ-11', 'blocked', 'failed', ['acme/one', 'acme/two']);
    answers.set('acme/one#1', merged('queue'));
    answers.set('acme/two#2', { state: 'open' });
    const before = await find('PROJ-11');

    await app.get(MergeWatch).run();

    const run = await find('PROJ-11');
    expect([run.status, run.state, run.stateReason, run.mergeOutcome, run.revision]).toEqual([
      'blocked',
      'failed',
      before.stateReason,
      null,
      before.revision,
    ]);
    expect(await loops('PROJ-11')).toEqual([]);
  });

  it('ends a run by its written requests: an open request in a read-only repository does not hold it', async () => {
    await doneRun('PROJ-20', ['acme/api', 'acme/legacy']);
    await app
      .get(DocumentRepository)
      .putDocument(await find('PROJ-20'), 'delivery', 'api published acme/api\nlegacy published acme/legacy\n');
    await markReadOnly(['PROJ-20'], ['legacy']);
    answers.set('acme/api#1', merged('ada', 'a1'));
    answers.set('acme/legacy#2', { state: 'open' });

    await app.get(MergeWatch).run();

    const run = await find('PROJ-20');
    expect(storedState(run).outcome).toBe('merged');
    expect(Object.keys(JSON.parse(run.mergeOutcome!).merged)).toEqual(['acme/api']);
  });

  it('does not settle a run closed by a request that was closed in a read-only repository', async () => {
    await doneRun('PROJ-21', ['acme/api', 'acme/legacy']);
    await app
      .get(DocumentRepository)
      .putDocument(await find('PROJ-21'), 'delivery', 'api published acme/api\nlegacy published acme/legacy\n');
    await markReadOnly(['PROJ-21'], ['legacy']);
    answers.set('acme/api#1', merged('ada', 'a1'));
    answers.set('acme/legacy#2', { state: 'closed', by: null, at: '2026-05-02T08:00:00Z' });

    await app.get(MergeWatch).run();

    expect(storedState(await find('PROJ-21')).outcome).toBe('merged');
  });

  it('ends a run whose only request is in a read-only repository with nothing merged, without asking the host', async () => {
    await doneRun('PROJ-22', ['acme/legacy']);
    await app.get(DocumentRepository).putDocument(await find('PROJ-22'), 'delivery', 'legacy published acme/legacy\n');
    await markReadOnly(['PROJ-22'], ['legacy']);
    answers.set('acme/legacy#1', { state: 'open' });

    await app.get(MergeWatch).run();

    const run = await find('PROJ-22');
    expect(storedState(run).outcome).toBe('merged');
    expect(JSON.parse(run.mergeOutcome!)).toEqual({ merged: {} });
    expect(reads).toBe(0);
  });

  it('ends a stopped run whose only request is in a read-only repository, and says that nothing was merged', async () => {
    await unfinishedRun('PROJ-23', 'failed', 'stopped', ['acme/legacy']);
    await app.get(DocumentRepository).putDocument(await find('PROJ-23'), 'delivery', 'legacy published acme/legacy\n');
    await markReadOnly(['PROJ-23'], ['legacy']);

    await app.get(MergeWatch).run();

    const run = await find('PROJ-23');
    expect([run.status, run.state, storedState(run).outcome]).toEqual(['done', 'done', 'merged']);
    expect((await loops('PROJ-23')).map((loop) => loop.reason)).toEqual([
      'Its merge requests are in read-only repositories, so nothing was merged while the run was stopped; the run is done.',
    ]);
  });

  it('keeps a stopped run while another request is open even if one was closed', async () => {
    await unfinishedRun('PROJ-12', 'failed', 'stopped', ['acme/one', 'acme/two']);
    answers.set('acme/one#1', { state: 'closed', by: 'grace', at: '2026-05-02T08:00:00Z' });
    answers.set('acme/two#2', { state: 'open' });

    await app.get(MergeWatch).run();

    expect((await find('PROJ-12')).status).toBe('failed');
  });

  it('turns a waiting run whose request was closed into done, closed', async () => {
    await unfinishedRun('PROJ-13', 'waiting', 'waiting', ['acme/demo']);
    answers.set('acme/demo#1', { state: 'closed', by: 'grace', at: '2026-05-02T08:00:00Z' });

    await app.get(MergeWatch).run();

    const run = await find('PROJ-13');
    expect([run.status, run.state, storedState(run).outcome]).toEqual(['done', 'done', 'closed']);
    expect((await loops('PROJ-13'))[0].reason).toContain('closed on GitHub while the run was waiting');
  });

  it('keeps a skipped subtask skipped when its merge requests are all closed', async () => {
    await unfinishedRun('PROJ-15', 'blocked', 'failed', ['acme/demo']);
    const skipped = await find('PROJ-15');
    writeRunState(skipped, { status: 'done', reason: { code: REASON.skipped, message: 'skipped by its epic: x' } });
    await storeRun(app.get(RunRepository), skipped);
    answers.set('acme/demo#1', { state: 'closed', by: 'grace', at: '2026-05-02T08:00:00Z' });

    await app.get(MergeWatch).run();

    const run = await find('PROJ-15');
    expect([storedState(run).outcome, storedState(run).reason?.message, run.mergeOutcome]).toEqual([
      'skipped',
      'skipped by its epic: x',
      null,
    ]);
  });

  it('leaves a running run with a merged request alone', async () => {
    await unfinishedRun('PROJ-14', 'running', 'working', ['acme/demo']);
    answers.set('acme/demo#1', merged('queue'));

    await app.get(MergeWatch).run();

    expect((await find('PROJ-14')).status).toBe('running');
    expect(reads).toBe(0);
  });

  it('does not watch a planned run: its merge request, if one was ever recorded, is not read', async () => {
    await unfinishedRun('PROJ-16', 'waiting', 'waiting', ['acme/demo']);
    await table().update(
      { key: 'PROJ-16' },
      { stateReason: JSON.stringify({ code: REASON.notStarted, on: 'backlog', message: 'Waits for f95' }) },
    );
    answers.set('acme/demo#1', merged('queue'));

    await app.get(MergeWatch).run();

    const run = await find('PROJ-16');
    expect([run.status, storedState(run).outcome, run.mergeOutcome]).toEqual(['waiting', null, null]);
    expect(reads).toBe(0);
  });

  describe('counting its pass', () => {
    const pass = () =>
      countQueries(app, () => inOperation({ kind: 'pass', name: 'merge watch' }, () => app.get(MergeWatch).run()));
    const documentReads = (sources: string[]) =>
      sources.filter((text) => text.startsWith('SELECT') && text.includes('"documents"')).length;

    /**
     * A done run with an open merge request and a delivery list, so the pass reads both and asks the host. Its done time
     * is stored and it has no reason, so the pass has nothing to write for it.
     */
    async function openRun(key: string): Promise<void> {
      await doneRun(key, ['acme/demo']);
      await table().update({ key }, { doneAt: new Date().toISOString(), stateReason: null });
      await app.get(DocumentRepository).putDocument(await find(key), 'delivery', 'demo published acme/demo\n');
    }

    it('sends the same statements for 3 and for 30 runs whose merge requests are open', async () => {
      answers.set('acme/demo#1', { state: 'open' });
      for (let at = 0; at < 3; at++) await openRun(`OPEN-${at}`);
      await backgroundWork.settled();
      const few = await pass();
      for (let at = 3; at < 30; at++) await openRun(`OPEN-${at}`);
      await backgroundWork.settled();
      const many = await pass();

      expect(few.statements).toBeGreaterThan(0);
      expect(many.statements).toBe(few.statements);
      expect(many.statements).toBeLessThanOrEqual(15);
      expect(few.findings).toEqual([]);
      expect(many.findings).toEqual([]);
    });

    it('reads the documents of 2 merged runs and of 5 merged runs in as many statements, each run keeping its own requirements', async () => {
      answers.set('acme/demo#1', merged('queue'));
      answers.set('acme/closed#1', { state: 'closed', by: null, at: '2026-05-01T10:00:00Z' });
      const settle = async (prefix: string, count: number) => {
        await reviewedRun(`${prefix}-closed`, 1, 'acme/closed');
        for (let at = 0; at < count; at++) await reviewedRun(`${prefix}-${at}`, 1 + (at % 2));
        return pass();
      };
      const two = await settle('TWO', 2);
      const five = await settle('FIVE', 5);

      for (const [prefix, count] of [
        ['TWO', 2],
        ['FIVE', 5],
      ] as const) {
        for (let at = 0; at < count; at++) {
          expect(await find(`${prefix}-${at}`)).toMatchObject({ requirementsMet: 1 + (at % 2), requirementsTotal: 2 });
        }
        expect(await find(`${prefix}-closed`)).toMatchObject({ requirementsMet: null, requirementsTotal: null });
      }
      expect(documentReads(five.sources)).toBe(documentReads(two.sources));
    });
  });
});
