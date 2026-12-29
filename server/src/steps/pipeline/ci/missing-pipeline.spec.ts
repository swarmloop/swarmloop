import { mkdirSync, mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { FakeClock } from '../../../core/fake-clock.spec-helpers';
import type { EventRepository } from '../../../history/documents/event.repository';
import type { RunRepository } from '../../../history/runs/run.repository';
import type { CodeHost, PipelineDiagnosis, PipelineRef } from '../../../integrations/code-host/code-host';
import { git } from '../../../testing/git-fixture';
import type { StepContext } from '../../step-core';
import { ERROR_CODES } from '../../../contract/reasons/error-codes';
import type { RunRebase } from '../../run-rebase';
import type { StepResult } from '../../contract/step-contract';
import { REBASE_COUNTER, NON_RETURN_COUNTERS, readLoopDetail } from '../../../history/visits/loop-detail';
import { missingPipeline, missingRuns } from './missing-pipeline';
import type { Seen } from '../report/report';
import type { RepositoryAccess } from '../../shared/git-work/repository-access';

const KEY = 'PROJ-500';
/** The origin the checkout stores. The worktrees below have another git origin, so a git read would name no project. */
const ORIGINS = {
  originOf: async (repo: string) => (repo === 'demo' ? 'https://gitlab.example/group/demo.git' : null),
};
const HOST_TEXT = 'merge request has a conflict with its base';
const CONFLICT: PipelineDiagnosis = { reason: HOST_TEXT, code: 'merge-conflict' };

interface World {
  root: string;
  run: { key: string; attemptsPipeline: number; currentStep: string; status: string };
  ref: PipelineRef;
  conflicts: (string | null)[];
  /** The loop rows the step recorded. */
  loops: { counter: string; attempt: number; detail: object | undefined }[];
  stored: Record<string, unknown>;
}

/** A worktree whose published sha, branch and files are what the step expects, and a run that waits at pipeline. */
function world(attemptsPipeline = 0): World {
  const root = mkdtempSync(join(tmpdir(), 'swarmloop-missing-pipeline-'));
  const cwd = join(root, 'worktrees', KEY, 'demo');
  mkdirSync(cwd, { recursive: true });
  git(cwd, ['init', '-b', 'feature/task']);
  git(cwd, ['remote', 'add', 'origin', 'https://gitlab.example/group/moved.git']);
  writeFileSync(join(cwd, 'a.txt'), 'a\n');
  git(cwd, ['add', '.']);
  git(cwd, ['-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-m', 'first']);
  const sha = git(cwd, ['rev-parse', 'HEAD']);
  return {
    root,
    run: { key: KEY, attemptsPipeline, currentStep: 'pipeline', status: 'running' },
    ref: { project: 'group/demo', ref: 'feature/task', sha },
    conflicts: [],
    loops: [],
    stored: { repos: ['demo'] },
  };
}

/** Every repository of the run is written: the access the run has when none is read only. */
const writtenAll: Pick<RepositoryAccess, 'written'> = {
  written: (_run, names) => Promise.resolve(names),
};

function look(
  w: World,
  diagnosis: PipelineDiagnosis,
  limit = 6,
  readyDraft: () => Promise<StepResult | null> = () => Promise.resolve(null),
  access: Pick<RepositoryAccess, 'written'> = writtenAll,
): Promise<StepResult> {
  const ctx = {
    opened: { run: w.run, startedAt: '2026-01-01T00:00:00.000Z' },
    calls: [],
    clock: new FakeClock(),
    reread: (artifact: { kind: string }) => Promise.resolve(w.stored[artifact.kind] ?? null),
    write: () => Promise.resolve(),
  } as unknown as StepContext;
  // The Rebase answers as RunRebase does for a head it leaves in place: the run goes to implement.
  const rebase: Pick<RunRebase, 'rebase'> = {
    rebase: (_key, _resume, _byParent, _byMain, _keepsWait, hostConflict) => {
      w.conflicts.push(hostConflict ?? null);
      w.run.currentStep = 'implement';
      w.run.status = 'waiting';
      return Promise.resolve('resolve');
    },
  };
  return missingPipeline({
    ctx,
    runs: { findRun: () => Promise.resolve(w.run) } as unknown as RunRepository,
    events: {
      recordLoop: (_run: unknown, counter: string, attempt: number, _reason: string, detail?: object) => {
        w.loops.push({ counter, attempt, detail });
        return Promise.resolve();
      },
    } as unknown as EventRepository,
    rebase,
    halted: () => false,
    root: w.root,
    origins: ORIGINS,
    access,
    limit,
    host: { diagnoseMissingPipeline: () => Promise.resolve(diagnosis) } as unknown as CodeHost,
    readyDraft,
    records: [w.ref],
    seen: [
      {
        project: 'group/demo',
        id: null,
        sha: w.ref.sha ?? '',
        url: '',
        status: '',
        jobs: [],
        runs: [],
        checks: [],
      },
    ],
    missing: ['demo'],
  });
}

describe('missingPipeline', () => {
  it('rebases a conflict whose commit was tried before, and hands the host text to implement', async () => {
    const w = world();
    w.stored.pipeline_rebases = JSON.stringify([`group/demo@${w.ref.sha}`]);

    const result = await look(w, CONFLICT);

    expect(result.route).toMatchObject({ to: 'wait', reason: 'automatic rebase' });
    expect(w.run.attemptsPipeline).toBe(1);
    // The row is written once the move ends, so it can name the step the run went to.
    expect(w.loops).toEqual([]);
    const ended = await result.afterClose?.({ exitCode: 0, message: '' });
    // The rebase is written under a counter that is no return, never under CI's.
    expect(w.loops).toHaveLength(1);
    expect(w.loops[0]).toMatchObject({ counter: REBASE_COUNTER, attempt: 1 });
    expect(readLoopDetail(JSON.stringify(w.loops[0].detail))).toEqual({ from: 'pipeline', to: 'implement' });
    expect(NON_RETURN_COUNTERS).toContain(REBASE_COUNTER);
    expect(w.conflicts).toEqual([HOST_TEXT]);
    expect(ended?.resume).toBe(false);
    expect(w.run.currentStep).toBe('implement');
    expect(w.run.status).not.toBe('blocked');
  });

  it('waits with the next look for a diagnosis with no code', async () => {
    const w = world();

    const result = await look(w, { reason: null });

    expect(result.route).toMatchObject({ to: 'wait', code: ERROR_CODES.CI_NOT_STARTED });
    expect(result.route).toMatchObject({ reason: expect.stringContaining('next look at') });
    expect(w.run.attemptsPipeline).toBe(0);
  });

  it('hands a diagnosis with no cause to the draft hand-off, and waits for CI only when it gives none', async () => {
    const handed = { route: { to: 'wait', reason: 'draft ready' } } as unknown as StepResult;

    const result = await look(world(), { reason: null }, 6, () => Promise.resolve(handed));

    expect(result).toBe(handed);
  });

  it('does not hand a merge conflict to the draft hand-off', async () => {
    const readyDraft = jest.fn(() => Promise.resolve(null));

    await look(world(), CONFLICT, 6, readyDraft);

    expect(readyDraft).not.toHaveBeenCalled();
  });

  it('stops at the limit and says how many automatic rebases were tried', async () => {
    const w = world(6);

    const result = await look(w, CONFLICT, 6);

    expect(result.route).toMatchObject({
      to: 'wait',
      reason: expect.stringContaining('automatic rebase limit reached after 6 automatic rebases'),
    });
    expect(w.run.attemptsPipeline).toBe(6);
  });

  it('stops for a worktree whose files changed', async () => {
    const w = world();
    writeFileSync(join(w.root, 'worktrees', KEY, 'demo', 'manual.txt'), 'edit');

    const result = await look(w, CONFLICT);

    expect(result.route).toMatchObject({
      to: 'wait',
      reason: expect.stringContaining('published SHA, local branch or working files changed'),
    });
    expect(w.run.attemptsPipeline).toBe(0);
  });

  it('rebases although a read-only repository is dirty: its files block nothing', async () => {
    const w = world();
    w.stored.repos = ['demo', 'legacy'];
    const legacy = join(w.root, 'worktrees', KEY, 'legacy');
    mkdirSync(legacy, { recursive: true });
    git(legacy, ['init', '-b', 'main']);
    writeFileSync(join(legacy, 'manual.txt'), 'edit');
    const access: Pick<RepositoryAccess, 'written'> = {
      written: (_run, names) => Promise.resolve(names.filter((name) => name !== 'legacy')),
    };

    const result = await look(w, CONFLICT, 6, undefined, access);

    expect(result.route).toMatchObject({ to: 'wait', reason: 'automatic rebase' });
    expect(w.run.attemptsPipeline).toBe(1);
  });
});

describe('missingRuns', () => {
  function lookAt(w: World, seen: Seen[]): Promise<string[] | null> {
    const ctx = {
      opened: { run: w.run },
      reread: (artifact: { kind: string }) => Promise.resolve(w.stored[artifact.kind] ?? null),
    } as unknown as StepContext;
    return missingRuns(ctx, ORIGINS, seen);
  }

  const noRun = (project: string): Seen => ({
    project,
    id: null,
    sha: '',
    url: '',
    status: 'none',
    jobs: [],
    runs: [],
    checks: [],
  });

  it('does not list a repository whose project is not watched', async () => {
    await expect(lookAt(world(), [noRun('group/other')])).resolves.toEqual([]);
  });

  it('lists a watched repository that showed no run and no check', async () => {
    await expect(lookAt(world(), [noRun('group/demo')])).resolves.toEqual(['demo']);
  });

  it('does not list a watched repository that showed a run', async () => {
    const run = { id: 1, status: 'success' as const, url: '', jobs: [] };
    await expect(lookAt(world(), [{ ...noRun('group/demo'), runs: [run] }])).resolves.toEqual([]);
  });

  it('does not list a watched repository that showed a check', async () => {
    const check = {
      id: 1,
      name: 'lint',
      app: 'ci',
      status: 'success' as const,
      durationMs: 1,
      url: '',
      summary: '',
      annotations: [],
      workflow: false,
      counts: true,
    };
    await expect(lookAt(world(), [{ ...noRun('group/demo'), checks: [check] }])).resolves.toEqual([]);
  });

  it('is null when the repo list is missing', async () => {
    const w = world();
    delete w.stored.repos;
    await expect(lookAt(w, [noRun('group/demo')])).resolves.toBeNull();
  });
});
