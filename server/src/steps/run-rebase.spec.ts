import { ConflictException } from '@nestjs/common';
import { RunRebase } from './run-rebase';
import { RunMoves } from './shared/base-moves/run-moves';
import { refusedAsBusy } from '../history/commands/run-busy';
import { REASON, type RunState } from '../contract/states/run-state';
import { actionsFor } from '../contract/commands/run-actions';
import { storedState, writeRunState } from '../history/run-state';
import { HostUnavailable, SwarmloopError } from '../core/errors/swarmloop-error';
import type { RunEntity } from '../history/entities';
import { rebaseFeatureRepos } from '../git/rebase';
import { ARTIFACTS } from './contract/artifacts';
import { ERROR_CODES } from '../contract/reasons/error-codes';
import { worktreesFingerprint } from './shared/visits/gate';

jest.mock('../git/rebase', () => ({ rebaseFeatureRepos: jest.fn(), completeRebase: async () => undefined }));
jest.mock('../git/worktree-lock', () => ({ withWorktrees: (_paths: string[], fn: () => unknown) => fn() }));
jest.mock('../git/repo-names', () => ({
  ...jest.requireActual('../git/repo-names'),
  mountsForStep: () => [],
}));
jest.mock('../git/git', () => ({ git: async () => 'same-head' }));
jest.mock('./shared/publishing/rebase-journal', () => ({ runJournal: () => ({}) }));
jest.mock('./shared/prompts/base-tips', () => ({
  BaseTips: class {
    known = async () => ({});
    recordMoved = async () => undefined;
  },
}));
jest.mock('./shared/visits/gate', () => ({
  ...jest.requireActual('./shared/visits/gate'),
  worktreesFingerprint: jest.fn(async () => 'moved-tree'),
}));

const PAST_GUARD = 'past the guard';
const EPIC_AT = '2026-01-01T00:00:00.000Z';
const SUBTASK_BLOCKED = 'SUBTASK_BLOCKED';

/** Each state a stored run can derive to without extra facts, with the stored row that gives it. */
const ROWS: {
  state: RunState;
  status: string;
  code?: string;
  merge?: { closed: { repo: string; by: null; at: string } };
}[] = [
  { state: 'waiting', status: 'waiting' },
  { state: 'working', status: 'running' },
  { state: 'waiting', status: 'waiting', code: 'RUNTIME_LIMIT' },
  { state: 'stopped', status: 'stopped', code: REASON.stopped },
  { state: 'stopped', status: 'failed', code: REASON.stopped },
  { state: 'waiting', status: 'waiting', code: REASON.ciNotRun },
  { state: 'failed', status: 'failed' },
  { state: 'waiting', status: 'done' },
  { state: 'done', status: 'done', merge: { closed: { repo: 'demo', by: null, at: '2026-11-11' } } },
];

/** A publisher that reads every repository of a run as written: a run with no read-only repository. */
const writtenEveryName = { written: async (_run: RunEntity, names: string[]) => names };

function rebaseOf(
  run: RunEntity,
  backToDraft: () => Promise<void> = async () => undefined,
  moves = new RunMoves(),
): RunRebase {
  const runs = {
    findRun: async () => run,
    childRuns: async () => [],
    held: () => false,
    bumpGeneration: async () => {
      throw new Error(PAST_GUARD);
    },
  };
  const drafts = { backToDraft };
  return new RunRebase(
    runs as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    drafts as never,
    {} as never,
    {} as never,
    {} as never,
    writtenEveryName as never,
    {} as never,
    moves,
  );
}

function runOf(row: (typeof ROWS)[number]): RunEntity {
  const run = {
    key: 'f36-1',
    epicAt: null,
    currentStep: 'implement',
    stateReason: null,
    mergeOutcome: null,
  } as unknown as RunEntity;
  writeRunState(run, {
    status: row.status,
    currentStep: 'implement',
    reason: row.code ? { code: row.code, message: 'why' } : undefined,
    merge: row.merge,
  });
  return run;
}

describe('run rebase', () => {
  it.each([
    ['a subtask waiting on a person the parent moves', { parentRunId: 7 }, true, PAST_GUARD],
    ['a working subtask the parent moves', { parentRunId: 7 }, true, 'f36-1 is working'],
    ['a subtask waiting on a person a person moves', { parentRunId: 7 }, false, PAST_GUARD],
    ['a run waiting on a person that is no subtask', { parentRunId: null }, true, PAST_GUARD],
  ])('takes %s only as the parent sends it', async (name, link, byParent, outcome) => {
    const run = { ...runOf({ state: 'waiting', status: 'waiting', code: SUBTASK_BLOCKED }), ...link };
    if (name.includes('working')) writeRunState(run, { status: 'running', currentStep: 'implement' });

    await expect(rebaseOf(run).rebase('f36-1', false, byParent)).rejects.toThrow(outcome);
  });

  it('refuses its parent a move of a waiting subtask whose step began, as a running one is', async () => {
    const run = { ...runOf({ state: 'waiting', status: 'waiting', code: SUBTASK_BLOCKED }), parentRunId: 7 };
    const moves = new RunMoves();
    await moves.beginStep('f36-1');

    const refused = await rebaseOf(run, undefined, moves)
      .rebase('f36-1', false, true)
      .then(
        () => null,
        (error: unknown) => error,
      );

    expect(refusedAsBusy(refused)).toBe(true);
  });

  it.each(ROWS)('follows what actionsFor offers for $status run in state $state', async (row) => {
    const run = runOf(row);
    const { state, reason, outcome } = storedState(run);
    expect(state).toBe(row.state);
    const offered = actionsFor(state, reason?.code ?? null, { outcome }).includes('rebase');
    const rebase = rebaseOf(run).rebase('f36-1');
    if (offered) {
      await expect(rebase).rejects.toThrow(PAST_GUARD);
    } else {
      await expect(rebase).rejects.toThrow(new ConflictException(`f36-1 is ${state}`).message);
    }
  });

  it.each([
    ['a split epic blocked by a subtask', { epicAt: EPIC_AT }, SUBTASK_BLOCKED, true, PAST_GUARD],
    ['a split epic blocked by a subtask, sent by a person', { epicAt: EPIC_AT }, SUBTASK_BLOCKED, false, PAST_GUARD],
    ['a run whose plan did not split, waiting on a person', { epicAt: null }, SUBTASK_BLOCKED, true, PAST_GUARD],
    ['a split epic blocked for another reason', { epicAt: EPIC_AT }, REASON.ciNotRun, true, PAST_GUARD],
  ])('takes a main move of %s', async (_name, link, code, byMain, outcome) => {
    const run = { ...runOf({ state: 'waiting', status: 'waiting', code }), ...link };
    await expect(rebaseOf(run).rebase('f36-1', false, false, byMain)).rejects.toThrow(outcome);
  });

  it('refuses a main move of an epic that runs', async () => {
    const run = { ...runOf({ state: 'working', status: 'running' }), epicAt: EPIC_AT };
    await expect(rebaseOf(run).rebase('f36-1', false, false, true)).rejects.toThrow('f36-1 is working');
  });

  it('rebases a stopped run, which Rebase is offered to', async () => {
    const run = runOf({ state: 'stopped', status: 'stopped', code: REASON.stopped });
    await expect(rebaseOf(run).rebase('f36-1')).rejects.toThrow(PAST_GUARD);
  });

  it('lets an outage of the host through when the merge request goes back to draft', async () => {
    const run = runOf({ state: 'stopped', status: 'stopped', code: REASON.stopped });
    const outage = new HostUnavailable('api.github.com', 'HTTP 503', '2026-11-12T15:00:00.000Z');
    await expect(rebaseOf(run, () => Promise.reject(outage)).rebase('f36-1')).rejects.toBe(outage);
  });

  it('turns any other error of the draft call into a conflict', async () => {
    const run = runOf({ state: 'stopped', status: 'stopped', code: REASON.stopped });
    const refused = () => Promise.reject(new SwarmloopError('draft refused'));
    await expect(rebaseOf(run, refused).rebase('f36-1')).rejects.toThrow(
      new ConflictException('draft refused').message,
    );
  });
});

/** A rebase whose move ends as `stop`, over fakes that record the documents, the stamps and where the run was started. */
function movingRun(
  currentStep: string,
  status: string,
  stop: 'clean' | 'conflict',
  {
    epicAt = null,
    publisher = {},
    parentRunId = null,
    reason,
    repos = 'demo',
    backToDraft = async () => undefined,
  }: {
    epicAt?: string | null;
    publisher?: object;
    parentRunId?: number | null;
    reason?: string;
    repos?: string;
    backToDraft?: () => Promise<void>;
  } = {},
) {
  const run = {
    key: 'f36-1',
    epicAt,
    parentRunId,
    generation: 1,
    currentStep,
    mergeOutcome: null,
  } as unknown as RunEntity;
  writeRunState(run, { status, currentStep, reason: reason ? { code: reason, message: 'why' } : undefined });
  const bodies: Record<string, string> = {
    [ARTIFACTS.repos.kind]: repos,
    [ARTIFACTS.requirements.kind]: 'req',
    [ARTIFACTS.implementation.kind]: 'notes',
  };
  const seen = { documents: [] as [string, string][], stamps: [] as unknown[], flow: [] as unknown[] };
  jest
    .mocked(rebaseFeatureRepos)
    .mockResolvedValue(
      stop === 'clean'
        ? { kind: 'clean', leases: [] }
        : { kind: 'conflict', repo: 'demo', files: [], stderr: '', base: 'b', commit: 'c' },
    );
  const runs = {
    findRun: async () => run,
    // A part of the epic runs: no rebase of an epic waits for its parts.
    childRuns: async () => [{ status: 'running' }],
    held: () => false,
    bumpGeneration: async () => void (run.generation += 1),
    change: async (_key: string, change: (fresh: RunEntity) => void) => change(run),
  };
  const documents = {
    latestBody: async (_key: string, kind: string) => bodies[kind] ?? null,
    putDocument: async (_run: RunEntity, kind: string, body: string) => void seen.documents.push([kind, body]),
    stampLatest: async (_run: RunEntity, kind: string, stamp: unknown) => void seen.stamps.push([kind, stamp]),
  };
  const flows = {
    activePhases: async () => ['checks'],
    noteFlow: async (...args: unknown[]) => void seen.flow.push(args),
  };
  const moves = new RunMoves();
  const rebase = new RunRebase(
    runs as never,
    documents as never,
    flows as never,
    { env: {} } as never,
    {} as never,
    { refreshAfterRebase: async () => undefined },
    { backToDraft } as never,
    { gitAccessFor: async () => ({ readerFor: () => null }) } as never,
    { branchOf: async () => 'feature/x', squashMessageOf: async () => 'msg' } as never,
    { of: async () => ({}) } as never,
    publisherOf(publisher) as never,
    { originOf: async () => null } as never,
    moves,
  );
  return { rebase, run, seen, moves };
}

/** The publisher a case hands in, with the default that reads every repository as written. */
function publisherOf(publisher: object): object {
  return { ...writtenEveryName, ...publisher };
}

describe('run rebase outcomes', () => {
  it('a clean move of a run past review starts at checks with its review gate counted on the new head', async () => {
    const { rebase, run, seen } = movingRun('pipeline', 'waiting', 'clean');

    expect(await rebase.rebase('f36-1', false, false, false, false, null)).toBe('start');

    expect(seen.stamps).toEqual([[ARTIFACTS.reviewReport.kind, { generation: 2, fingerprint: 'moved-tree' }]]);
    expect(run.currentStep).toBe('checks');
    expect(seen.flow).toEqual([['f36-1', ['checks', 'ci'], 'checks', 'rebase']]);
  });

  it('a read-only repository is not rebased', async () => {
    const readOnly = { written: async (_run: RunEntity, names: string[]) => names.filter((name) => name !== 'legacy') };
    const { rebase } = movingRun('pipeline', 'waiting', 'clean', { publisher: readOnly, repos: 'demo\nlegacy' });

    expect(await rebase.rebase('f36-1', false, false, false, false, null)).toBe('start');

    expect(jest.mocked(rebaseFeatureRepos).mock.calls.at(-1)?.[0].repos).toEqual(['demo']);
    const fingerprinted = jest.mocked(worktreesFingerprint).mock.calls.at(-1)?.[0] ?? [];
    expect(fingerprinted.map((path) => path.split('/').pop())).toEqual(['demo']);
  });

  it('rebases an epic while a part of it runs', async () => {
    const published: string[] = [];
    const publisher = { publishRebased: async (key: string) => void published.push(key) };
    const { rebase } = movingRun('implement', 'waiting', 'clean', {
      epicAt: EPIC_AT,
      publisher,
      reason: ERROR_CODES.SUBTASKS_RUNNING,
    });

    expect(await rebase.rebase('f36-1')).toBe('start');

    expect(published).toEqual(['f36-1']);
  });

  it('keeps a move of the run in flight until it ends, whether it ends clean or fails', async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const { rebase, moves } = movingRun('pipeline', 'waiting', 'clean', {
      backToDraft: () => held.then(() => Promise.reject(new SwarmloopError('draft refused'))),
    });
    let ended = false;

    const move = rebase.rebase('f36-1');
    const settled = moves.whenNoMove('f36-1').then(() => (ended = true));
    await new Promise((resolve) => setImmediate(resolve));
    expect(ended).toBe(false);
    release();

    await expect(move).rejects.toThrow('draft refused');
    await settled;
    expect(ended).toBe(true);
  });

  it('publishes the rebased branch of a run whose plan split, so its subtasks move onto it', async () => {
    const published: string[] = [];
    const publisher = { publishRebased: async (key: string) => void published.push(key) };
    const { rebase } = movingRun('pipeline', 'waiting', 'clean', { epicAt: EPIC_AT, publisher });

    await rebase.rebase('f36-1', false, false, false, false, null);

    expect(published).toEqual(['f36-1']);
  });

  it('publishes nothing for a run whose plan did not split', async () => {
    const published: string[] = [];
    const publisher = { publishRebased: async (key: string) => void published.push(key) };
    const { rebase } = movingRun('pipeline', 'waiting', 'clean', { publisher });

    await rebase.rebase('f36-1', false, false, false, false, null);

    expect(published).toEqual([]);
  });

  it('a clean move of a done run starts at checks', async () => {
    const { rebase, run, seen } = movingRun('commit', 'done', 'clean');
    run.mergeOutcome = null;

    expect(await rebase.rebase('f36-1', false, false, false, false, null)).toBe('start');

    expect(seen.documents).toContainEqual([ARTIFACTS.rebaseMergeSkip.kind, 'skip\n']);
    expect(run.currentStep).toBe('checks');
  });

  it('resumes a clean move of a run that is still before review', async () => {
    const { rebase, seen } = movingRun('code-review', 'waiting', 'clean');

    expect(await rebase.rebase('f36-1', false, false, false, false, null)).toBe('resume');
    expect(seen.stamps).toEqual([]);
  });

  it('ends a wait on a person that its move made stale when the move resumes the run', async () => {
    const { rebase, run } = movingRun('checks', 'waiting', 'clean', { reason: ERROR_CODES.REBASE_CONFLICT });

    expect(await rebase.rebase('f36-1')).toBe('resume');

    expect(storedState(run).reason).toBeNull();
    expect(run.currentStep).toBe('checks');
  });

  it('a move with a conflict starts at implement', async () => {
    const { rebase, run, seen } = movingRun('pipeline', 'waiting', 'conflict');

    expect(await rebase.rebase('f36-1', false, false, false, false, null)).toBe('resolve');

    expect(run.currentStep).toBe('implement');
    expect(seen.documents).toContainEqual([ARTIFACTS.rebaseConflict.kind, 'pending\n']);
    expect(seen.stamps).toEqual([]);
  });

  describe('a subtask its parent moves', () => {
    const MOVED_BY_PARENT = [false, true, false, false, null] as const;

    it('goes on at its checks when a check blocked it and the move is clean', async () => {
      const { rebase } = movingRun('checks', 'failed', 'clean', { parentRunId: 7, reason: ERROR_CODES.CHECK_FAILED });

      expect(await rebase.rebase('f36-1', ...MOVED_BY_PARENT)).toBe('resume');
    });

    it('goes to implement when a check blocked it and the move conflicts', async () => {
      const { rebase, run, seen } = movingRun('checks', 'failed', 'conflict', {
        parentRunId: 7,
        reason: ERROR_CODES.CHECK_FAILED,
      });

      expect(await rebase.rebase('f36-1', ...MOVED_BY_PARENT)).toBe('resolve');

      expect(run.currentStep).toBe('implement');
      expect(storedState(run).state).not.toBe('blocked');
      expect(seen.documents).toContainEqual([ARTIFACTS.rebaseConflict.kind, 'pending\n']);
    });

    it('goes on from implement when an unfixed pipeline blocked it', async () => {
      const { rebase, run } = movingRun('implement', 'waiting', 'clean', {
        parentRunId: 7,
        reason: ERROR_CODES.PIPELINE_UNFIXED,
      });

      expect(await rebase.rebase('f36-1', ...MOVED_BY_PARENT)).toBe('start');

      expect(run.currentStep).toBe('implement');
      expect(storedState(run).state).toBe('waiting');
    });

    it('goes on at its checks when it waited at its merge request', async () => {
      const { rebase, run } = movingRun('merge-request', 'waiting', 'clean', {
        parentRunId: 7,
        reason: ERROR_CODES.STEP_FAILED,
      });

      expect(await rebase.rebase('f36-1', ...MOVED_BY_PARENT)).toBe('start');

      expect(run.currentStep).toBe('checks');
    });

    it.each([
      ['waits on a person for another reason', ERROR_CODES.SPEND_LIMIT, 'waiting', 'pipeline', false],
      ['waits on a sibling', ERROR_CODES.SUBTASK_WAITING, 'waiting', 'research', true],
    ])('stays as it was when it %s', async (_name, reason, status, step, keepsWait) => {
      const { rebase, run } = movingRun(step, status, 'clean', { parentRunId: 7, reason });
      const before = storedState(run);

      expect(await rebase.rebase('f36-1', false, true, false, keepsWait, null)).toBe('stay');

      expect(storedState(run)).toEqual(before);
      expect(run.currentStep).toBe(step);
    });
  });

  it("keeps a limit through a person's Rebase", async () => {
    const { rebase, run } = movingRun('pipeline', 'waiting', 'clean', { reason: ERROR_CODES.SPEND_LIMIT });
    const before = storedState(run);

    expect(await rebase.rebase('f36-1')).toBe('stay');

    expect(storedState(run)).toEqual(before);
    expect(run.currentStep).toBe('pipeline');
  });

  it('starts an epic between passes at implement after a main move, still waiting there', async () => {
    const published: string[] = [];
    const publisher = { publishRebased: async (key: string) => void published.push(key) };
    const { rebase, run } = movingRun('implement', 'waiting', 'clean', {
      epicAt: EPIC_AT,
      publisher,
      reason: ERROR_CODES.SUBTASK_WAITING,
    });

    expect(await rebase.rebase('f36-1', false, false, true, false, null)).toBe('start');

    expect(published).toEqual(['f36-1']);
    expect(run.currentStep).toBe('implement');
    expect(storedState(run).state).toBe('waiting');
  });

  it('runs again a main move that a restart cut after it started the epic at implement, and publishes its branch again', async () => {
    const published: string[] = [];
    const publisher = { publishRebased: async (key: string) => void published.push(key) };
    const { rebase, run } = movingRun('implement', 'waiting', 'clean', {
      epicAt: EPIC_AT,
      publisher,
      reason: ERROR_CODES.SUBTASKS_RUNNING,
    });

    expect(await rebase.rebase('f36-1', false, false, true, false, null)).toBe('start');
    const afterFirst = storedState(run);
    expect(await rebase.rebase('f36-1', false, false, true, false, null)).toBe('start');

    expect(storedState(run)).toEqual(afterFirst);
    expect(run.currentStep).toBe('implement');
    expect(published).toEqual(['f36-1', 'f36-1']);
  });

  it.each([
    ['the host text', 'CONFLICT in a.txt', 'CONFLICT in a.txt'],
    ['that the host gave no reason', '  \n', 'the code host reported a conflict and gave no reason'],
  ])('hands the conflict agent the host text, or says the host gave no reason (%s)', async (_name, text, said) => {
    const { rebase, run, seen } = movingRun('pipeline', 'waiting', 'clean');

    expect(await rebase.rebase('f36-1', false, false, false, false, text)).toBe('resolve');

    expect(seen.documents).toContainEqual([ARTIFACTS.rebaseConflict.kind, `pending\nhost-conflict\n${said}\n`]);
    expect(run.currentStep).toBe('implement');
  });
});
