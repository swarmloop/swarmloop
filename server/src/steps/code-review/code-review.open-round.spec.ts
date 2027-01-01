import 'reflect-metadata';

import { mkdtemp, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { StepStopped } from '../../agent/run/step-stopped';
import { RunStop } from '../../agent/run/stop';
import type { AgentRunInput, AgentRunResult } from '../../agent/run/runner';
import { DataSource } from 'typeorm';
import { RunRepository } from '../../history/runs/run.repository';
import { latestStatuses, StepStatuses } from '../../history/step-status';
import { storeRun } from '../../testing/store-run.spec-helpers';
import { putStamped } from '../shared/visits/gate.spec-helpers';
import { PipelineService } from '../../pipeline/pipeline.service';
import { gitWorktree } from '../../testing/git-worktree.spec-helpers';
import { OpenReviewRounds, type OpenReviewRound } from '../shared/review-rounds/open-review-rounds';
import { answerFor, boot, result, seed, writeEnv } from './code-review.step.spec-helpers';

describe('open round of the code-review visit', () => {
  let root: string;
  let app: Awaited<ReturnType<typeof boot>>;
  let current: (input: AgentRunInput) => Promise<AgentRunResult>;
  /** The open round of the run as each launch saw it, with the step that launched. */
  let seen: { step: string; round: OpenReviewRound | undefined }[];
  const rounds = (): OpenReviewRounds => app.get(OpenReviewRounds);
  /** The newest status of each step of a run, as its rows read now. */
  const statusesOf = async (key: string): Promise<Map<string, string>> => {
    const run = await app.get(RunRepository).findRun(key);
    return (await latestStatuses(app.get(DataSource).manager, [run?.id ?? 0])).get(run?.id ?? 0) ?? new Map();
  };

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'swarmloop-open-round-'));
    await writeEnv(root);
    app = await boot(
      root,
      jest.fn((input: AgentRunInput) => {
        seen.push({ step: input.step, round: rounds().of(input.runKey) });
        return current(input);
      }),
    );
  });

  afterAll(async () => {
    await app.close();
    await rm(root, { recursive: true, force: true });
  });

  beforeEach(() => {
    seen = [];
    current = async (input) => result(answerFor(input.step), input.step);
  });

  async function start(key: string): Promise<void> {
    gitWorktree(join(root, 'worktrees', key, 'billing-api'));
    await seed(app, key);
  }

  it('writes each reviewer row as it launches, the code-review row waiting while reviewers work and running for the report', async () => {
    await start('OPEN-7');
    const launched: { step: string; rows: Map<string, string> }[] = [];
    current = async (input) => {
      launched.push({ step: input.step, rows: await statusesOf('OPEN-7') });
      return result(answerFor(input.step), input.step);
    };
    await app.get(PipelineService).step('code-review', 'OPEN-7');
    const reviewers = launched.filter((item) => item.step !== 'code-review-report');
    expect(reviewers).toHaveLength(3);
    for (const item of reviewers) {
      expect(item.rows.get(item.step)).toBe('running');
      expect(item.rows.get('code-review')).toBe('waiting');
    }
    const report = launched.find((item) => item.step === 'code-review-report');
    expect(report?.rows.get('code-review')).toBe('running');
    expect([...(await statusesOf('OPEN-7')).values()].some((status) => ['preparing', 'running'].includes(status))).toBe(
      false,
    );
  });

  it('writes each reviewer row preparing from its admission to its launch, and the report on the code-review row', async () => {
    await start('OPEN-9');
    const statuses = app.get(StepStatuses);
    const launch = statuses.launched.bind(statuses);
    const atLaunch: { step: string; rows: Map<string, string> }[] = [];
    const spy = jest.spyOn(statuses, 'launched').mockImplementation(async (run, step) => {
      atLaunch.push({ step, rows: await statusesOf('OPEN-9') });
      return launch(run, step);
    });
    try {
      await app.get(PipelineService).step('code-review', 'OPEN-9');
    } finally {
      spy.mockRestore();
    }
    const reviewers = atLaunch.filter((item) => item.step !== 'code-review-report');
    expect(reviewers).toHaveLength(3);
    for (const item of reviewers) expect(item.rows.get(item.step)).toBe('preparing');
    expect(atLaunch.find((item) => item.step === 'code-review-report')?.rows.get('code-review')).toBe('preparing');
  });

  it('passes the working reviewer steps and the due report to the round open', async () => {
    await start('OPEN-11');
    const statuses = app.get(StepStatuses);
    const open = statuses.openRound.bind(statuses);
    const opened: { key: string; working: readonly string[]; reportDue: boolean }[] = [];
    const spy = jest.spyOn(statuses, 'openRound').mockImplementation(async (run, round) => {
      opened.push({ key: run.key, working: round.working, reportDue: round.reportDue });
      return open(run, round);
    });
    try {
      await app.get(PipelineService).step('code-review', 'OPEN-11');
    } finally {
      spy.mockRestore();
    }
    expect(opened).toHaveLength(1);
    expect(opened[0].key).toBe('OPEN-11');
    expect([...opened[0].working].sort()).toEqual(
      ['code-review-behavior', 'code-review-code', 'code-review-requirements'].sort(),
    );
    expect(opened[0].reportDue).toBe(true);
  });

  it('writes a kept return as returned and a kept ok reviewer as done at the round open, whatever the cut row read', async () => {
    await start('OPEN-10');
    const runs = app.get(RunRepository);
    const statuses = app.get(StepStatuses);
    const run = (await runs.findRun('OPEN-10'))!;
    // The round was cut while its code reviewer ran: the row settles to failed, and the retry finds the stored decisions.
    run.status = 'running';
    run.currentStep = 'code-review';
    await storeRun(runs, run);
    await statuses.admit(run, 'code-review-code');
    await statuses.launched(run, 'code-review-code');
    await statuses.settleReviewers(run);
    run.status = 'failed';
    await storeRun(runs, run);
    await putStamped(app, run, 'review_code', 'notes\ndecision: return\n', ['billing-api']);
    await putStamped(app, run, 'review_requirements', 'notes\ndecision: ok\n', ['billing-api']);
    current = async (input) =>
      result(answerFor(input.step, input.step === 'code-review-code' ? 'return' : 'ok'), input.step);
    await app.get(PipelineService).step('code-review', 'OPEN-10');
    const latest = await statusesOf('OPEN-10');
    expect(latest.get('code-review-code')).toBe('returned');
    expect(latest.get('code-review-requirements')).toBe('done');
  });

  it('holds all three reviewers and a due report, and marks the report started when its agent launches', async () => {
    await start('OPEN-2');
    await app.get(PipelineService).step('code-review', 'OPEN-2');
    const reviewers = seen.filter((item) => item.step !== 'code-review-report');
    expect(reviewers).toHaveLength(3);
    for (const item of reviewers) {
      expect(item.round).toMatchObject({ reportDue: true, reportStarted: false });
      expect(item.round?.reviewers).toHaveLength(3);
    }
    expect(seen.find((item) => item.step === 'code-review-report')?.round).toMatchObject({ reportStarted: true });
    expect(rounds().of('OPEN-2')).toBeUndefined();
  });

  describe('clears the round whatever the end', () => {
    async function ended(key: string): Promise<void> {
      await start(key);
      await app.get(PipelineService).step('code-review', key);
      expect(seen.length).toBeGreaterThan(0);
      expect(seen[0]?.round).toBeDefined();
      expect(rounds().of(key)).toBeUndefined();
    }

    it('on a failure', async () => {
      current = async (input) => ({ ...result('crashed', input.step), exitCode: 1 });
      await ended('OPEN-3');
      expect((await app.get(RunRepository).findRun('OPEN-3'))?.status).toBe('failed');
    });

    it('on a provider limit', async () => {
      current = async (input) => ({
        ...result("You've hit your 5-hour limit", input.step),
        limit: { window: '5-hour', resetsAt: '2099-01-01T00:00:00.000Z' },
      });
      await ended('OPEN-4');
    });

    it('on a stop', async () => {
      await start('OPEN-5');
      let setDuring: OpenReviewRound | undefined;
      current = async () => {
        setDuring = rounds().of('OPEN-5');
        app.get(RunStop).halt('OPEN-5', {});
        throw new StepStopped();
      };
      await app.get(PipelineService).step('code-review', 'OPEN-5');
      expect(setDuring?.reviewers).toEqual(['requirements', 'code', 'behavior']);
      expect((await app.get(RunRepository).findRun('OPEN-5'))?.status).toBe('stopped');
      expect(rounds().of('OPEN-5')).toBeUndefined();
    });

    it('on a crash after the round was set', async () => {
      await start('OPEN-6');
      let setDuring: OpenReviewRound | undefined;
      current = async () => {
        setDuring = rounds().of('OPEN-6');
        throw new Error('docker is gone');
      };
      await app.get(PipelineService).step('code-review', 'OPEN-6');
      expect(setDuring?.reviewers).toEqual(['requirements', 'code', 'behavior']);
      expect(rounds().of('OPEN-6')).toBeUndefined();
    });
  });
});
