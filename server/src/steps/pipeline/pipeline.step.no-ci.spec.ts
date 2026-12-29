import 'reflect-metadata';

import { mkdirSync } from 'fs';
import { mkdtemp, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';

import { RunStop } from '../../agent/run/stop';
import { HostUnavailable } from '../../core/errors/swarmloop-error';
import { DocumentRepository } from '../../history/documents/document.repository';
import { EventRepository } from '../../history/documents/event.repository';
import { REBASE_COUNTER, readLoopDetail } from '../../history/visits/loop-detail';
import { RunRepository } from '../../history/runs/run.repository';
import { VisitRepository } from '../../history/visits/visit.repository';
import type { PipelineRef } from '../../integrations/code-host/code-host';
import { CodeHostRegistry } from '../../integrations/code-host/code-host.registry';
import { PipelineService } from '../../pipeline/pipeline.service';
import { git } from '../../testing/runs.spec-helpers';
import { storeRun } from '../../testing/store-run.spec-helpers';
import { RunRebase } from '../run-rebase';
import { markReadOnly } from '../shared/visits/gate.spec-helpers';
import { renderMergeRequest } from '../merge-request/record';
import {
  appCheck,
  boot,
  commitAll,
  fakeWait,
  gitRepo,
  one,
  seed,
  shot,
  stampSettled,
  two,
} from './pipeline.step.spec-helpers';

const KEY = 'PROJ-330';
/** A host whose branches never had a pipeline: nothing on any commit, nothing on the whole branch. */
const nothing = () => Promise.resolve({ snapshot: null });
const never = jest.fn(() => Promise.resolve({ found: false }));
/** A host that reports no CI for any project. */
const off = () => jest.fn(() => Promise.resolve(false));
const RETRY_AT = '2026-11-12T15:00:00.000Z';

type App = Awaited<ReturnType<typeof boot>>;

/** One worktree of the run, on a host origin, with the review and published refs settled, and one merge request. */
async function settledRun(app: App, root: string, draft: boolean, body = one): Promise<void> {
  await seed(app, KEY, body);
  const run = await app.get(RunRepository).findRun(KEY);
  await app.get(DocumentRepository).putDocument(run!, 'repos', 'demo\n');
  await gitRepo(app, join(root, 'worktrees', KEY, 'demo'), 'https://gitlab.example/group/demo.git');
  await stampSettled(app, KEY, ['demo']);
  const record = { project: 'group/demo', iid: 1, url: 'https://gitlab.example/group/demo/-/merge_requests/1', draft };
  await app
    .get(DocumentRepository)
    .putDocument(run!, 'merge_request', renderMergeRequest([{ ...record, summary: 'x' }]));
}

function setDraft() {
  const drafts = new Map<string, boolean>([['group/demo!1', true]]);
  const mock = jest.fn((project: string, iid: number, draft: boolean) => {
    drafts.set(`${project}!${iid}`, draft);
    return Promise.resolve();
  });
  return { drafts, mock };
}

describe('pipeline step and projects with no CI', () => {
  afterEach(() => jest.restoreAllMocks());

  it('waits for a merge request check when main never had a pipeline', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-pipe-mr-check-'));
    const withCheck = { ...shot('success', []), runs: [], checks: [appCheck({ status: 'success' })] };
    const read = jest.fn(() => Promise.resolve({ snapshot: withCheck }));
    const app = await boot(root, read, jest.fn(), undefined, undefined, undefined, { readBranchHasPipeline: never });
    try {
      await seed(app, KEY, one);
      const result = await app.get(PipelineService).step('pipeline', KEY);
      expect(result.exitCode).toBe(0);
      expect(result.message).toContain('pipeline done');
      expect((await app.get(RunRepository).findRun(KEY))?.status).toBe('done');
    } finally {
      await app.close();
    }
  });

  it('waits for a merge request pipeline that shows up on a later tick of the start wait', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-pipe-late-mr-'));
    const clock = fakeWait();
    let looks = 0;
    const read = jest.fn((_ref: PipelineRef) => {
      looks += 1;
      return Promise.resolve({ snapshot: looks < 3 ? null : shot('success', []) });
    });
    const app = await boot(
      root,
      read,
      jest.fn(),
      'TICK_MS=1\nPIPELINE_START_TIMEOUT_MS=50\nPIPELINE_TIMEOUT_MS=1500\n',
      undefined,
      clock,
      { readBranchHasPipeline: never },
    );
    try {
      await settledRun(app, root, false);
      const result = await app.get(PipelineService).step('pipeline', KEY);
      expect(result.exitCode).toBe(0);
      expect(await app.get(DocumentRepository).latestBody(KEY, 'pipeline_log')).toContain('result: pass');
    } finally {
      await app.close();
    }
  });

  it('ends skipped, reads no pipeline and marks the merge request ready when the host reports no CI', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-pipe-off-'));
    const host = setDraft();
    const read = jest.fn(nothing);
    const app = await boot(root, read, jest.fn(), undefined, undefined, undefined, {
      ciEnabled: off(),
      setDraft: host.mock,
    });
    try {
      await settledRun(app, root, true);
      const result = await app.get(PipelineService).step('pipeline', KEY);
      expect(result.exitCode).toBe(0);
      expect(result.message).toContain('CI skipped: no CI on group/demo');
      expect(read).not.toHaveBeenCalled();
      expect(host.drafts.get('group/demo!1')).toBe(false);
      expect(await app.get(DocumentRepository).latestBody(KEY, 'merge_request')).toContain('draft: false');
      const run = (await app.get(RunRepository).findRun(KEY))!;
      expect(run.status).toBe('done');
      const stats = (await app.get(VisitRepository).listStats(run.id)).filter((stat) => stat.step === 'pipeline');
      expect(stats.map((stat) => [stat.status, stat.reasonCode])).toEqual([['skipped', 'NO_CI']]);
    } finally {
      await app.close();
    }
  });

  it('ends skipped without the CI wait when the host reports no CI, though no pipeline ever showed', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-pipe-off-fast-'));
    const clock = fakeWait();
    const started = clock.now();
    const app = await boot(
      root,
      jest.fn(nothing),
      jest.fn(),
      'TICK_MS=1\nPIPELINE_START_TIMEOUT_MS=50\nPIPELINE_TIMEOUT_MS=1500\n',
      undefined,
      clock,
      { ciEnabled: off() },
    );
    try {
      await settledRun(app, root, false);
      const result = await app.get(PipelineService).step('pipeline', KEY);
      expect(result.message).toContain('CI skipped: no CI on group/demo');
      expect(clock.now()).toBe(started);
    } finally {
      await app.close();
    }
  });

  it('does not mark a draft ready for a run with no CI that was asked to stop', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-pipe-no-ci-stop-'));
    const host = setDraft();
    const app = await boot(root, jest.fn(nothing), jest.fn(), undefined, undefined, undefined, {
      ciEnabled: off(),
      setDraft: host.mock,
    });
    try {
      await settledRun(app, root, true);
      jest.spyOn(app.get(RunStop), 'halted').mockReturnValue(true);
      const result = await app.get(PipelineService).step('pipeline', KEY);
      expect(result.message).toContain('Stopped by request');
      expect(host.drafts.get('group/demo!1')).toBe(true);
    } finally {
      await app.close();
    }
  });

  it('goes back to code-review, not skipped, when the stamped gates of a run with no CI are stale', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-pipe-no-ci-stale-'));
    const app = await boot(root, jest.fn(nothing), jest.fn(), undefined, undefined, undefined, { ciEnabled: off() });
    try {
      await settledRun(app, root, false);
      await app.get(RunRepository).bumpGeneration(KEY);
      const result = await app.get(PipelineService).step('pipeline', KEY);
      expect(result.exitCode).toBe(0);
      expect(result.message).toContain('pipeline result is stale: back to code-review');
      expect((await app.get(RunRepository).findRun(KEY))?.currentStep).toBe('code-review');
    } finally {
      await app.close();
    }
  });

  it('ends skipped, not back to code-review, when only a read-only repository changed after the gates were stamped', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-pipe-no-ci-read-only-'));
    const host = setDraft();
    const app = await boot(root, jest.fn(nothing), jest.fn(), undefined, undefined, undefined, {
      ciEnabled: off(),
      setDraft: host.mock,
    });
    try {
      await settledRun(app, root, true);
      const documents = app.get(DocumentRepository);
      const run = (await app.get(RunRepository).findRun(KEY))!;
      const legacy = join(root, 'worktrees', KEY, 'legacy');
      await gitRepo(app, legacy, 'https://gitlab.example/group/legacy.git');
      await writeFile(join(legacy, 'notes.txt'), 'legacy\n');
      commitAll(legacy, 'legacy');
      await documents.putDocument(run, 'repos', 'demo\nlegacy\n');
      await markReadOnly(app, KEY, ['legacy']);
      await writeFile(join(legacy, 'notes.txt'), 'edited\n');
      const result = await app.get(PipelineService).step('pipeline', KEY);
      expect(result.message).toContain('CI skipped: no CI on group/demo');
      expect(result.message).not.toContain('back to code-review');
      expect((await app.get(RunRepository).findRun(KEY))?.status).toBe('done');
      expect(host.drafts.get('group/demo!1')).toBe(false);
    } finally {
      await app.close();
    }
  });

  it('passes a run whose other project has CI and names the project with none in the log', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-pipe-mixed-'));
    const read = jest.fn((ref: PipelineRef) =>
      ref.project === 'group/demo' ? Promise.resolve({ snapshot: shot('success', []) }) : nothing(),
    );
    const ciEnabled = jest.fn((project: string) => Promise.resolve(project === 'group/demo'));
    const app = await boot(root, read, jest.fn(), undefined, undefined, undefined, { ciEnabled });
    try {
      await seed(app, KEY, two);
      const result = await app.get(PipelineService).step('pipeline', KEY);
      expect(result.exitCode).toBe(0);
      const log = (await app.get(DocumentRepository).latestBody(KEY, 'pipeline_log')) ?? '';
      expect(log).toContain('result: pass');
      expect(log).toContain('project: group/demo');
      expect(log).not.toContain('project: group/web');
      expect(log).toContain('no CI: group/web');
      const run = (await app.get(RunRepository).findRun(KEY))!;
      const stats = (await app.get(VisitRepository).listStats(run.id)).filter((stat) => stat.step === 'pipeline');
      expect(stats.map((stat) => stat.reasonCode)).toEqual([null]);
      expect(read.mock.calls.map(([ref]) => ref.project)).not.toContain('group/web');
    } finally {
      await app.close();
    }
  });

  it('ends a run recorded with three projects the host reports no CI for skipped, with its merge request ready', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-pipe-bootstrap-'));
    const host = setDraft();
    const app = await boot(root, jest.fn(nothing), jest.fn(), undefined, undefined, undefined, {
      ciEnabled: off(),
      setDraft: host.mock,
    });
    const three = `${two}\nproject: group/fork\nref: feature/PROJ-300-ship\n`;
    try {
      await settledRun(app, root, true, three);
      const result = await app.get(PipelineService).step('pipeline', KEY);
      expect(result.exitCode).toBe(0);
      expect(result.message).toContain('no CI on group/demo');
      expect(result.message).toContain('no CI on group/fork');
      expect(host.drafts.get('group/demo!1')).toBe(false);
    } finally {
      await app.close();
    }
  });

  it('waits with the outage, naming the project and the access, when the host cannot say whether it has CI', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-pipe-ci-access-'));
    const read = jest.fn(nothing);
    const detail = 'HTTP 403: the token may not read the CI of group/demo (needs read_api scope)';
    const ciEnabled = jest.fn(() => Promise.reject(new HostUnavailable('gitlab.example', detail, RETRY_AT)));
    const app = await boot(root, read, jest.fn(), undefined, undefined, undefined, { ciEnabled });
    try {
      await settledRun(app, root, false);
      await app.get(PipelineService).step('pipeline', KEY);
      const run = await app.get(RunRepository).findRun(KEY);
      expect(run?.status).toBe('waiting');
      expect(JSON.parse(run?.stateReason ?? '{}')).toMatchObject({ code: 'HOST_UNAVAILABLE', retryAt: RETRY_AT });
      expect(run?.stateReason).toContain('group/demo');
      expect(run?.stateReason).toContain('read_api scope');
      expect(read).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it('ends skipped with the text of a commit that had no origin to push', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-pipe-ci-skip-'));
    const app = await boot(root, jest.fn(nothing), jest.fn());
    try {
      await seed(app, KEY, '');
      const run = await app.get(RunRepository).findRun(KEY);
      await app.get(DocumentRepository).putDocument(run!, 'ci_skip', 'CI skipped: there is no origin to push.\n');
      const result = await app.get(PipelineService).step('pipeline', KEY);
      expect(result.exitCode).toBe(0);
      expect(result.message).toContain('CI skipped: there is no origin to push.');
    } finally {
      await app.close();
    }
  });

  it('takes the automatic rebase at the first look when the host names a conflict, without waiting the start timeout', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-pipe-early-conflict-'));
    const clock = fakeWait();
    const app = await boot(
      root,
      jest.fn(nothing),
      jest.fn(),
      'TICK_MS=1\nPIPELINE_START_TIMEOUT_MS=50\nPIPELINE_TIMEOUT_MS=1500\n',
      undefined,
      clock,
    );
    try {
      const cwd = join(root, 'worktrees', KEY, 'demo');
      await gitRepo(app, cwd, 'https://gitlab.example/group/demo.git');
      mkdirSync(join(cwd, '.github', 'workflows'), { recursive: true });
      await writeFile(join(cwd, '.github', 'workflows', 'ci.yml'), 'name: CI\non: pull_request\n');
      git(cwd, ['checkout', '-b', 'feature/task']);
      const sha = commitAll(cwd, 'base');
      await seed(app, KEY, `project: group/demo\nref: feature/task\nsha: ${sha}\n`);
      const runs = app.get(RunRepository);
      const run = (await runs.findRun(KEY))!;
      await app.get(DocumentRepository).putDocument(run, 'repos', 'demo\n');
      (await app.get(CodeHostRegistry).forRun(null)).byName('gitlab').diagnoseMissingPipeline = jest.fn(async () => ({
        reason: 'MR has conflicts',
        code: 'merge-conflict' as const,
      }));
      jest.spyOn(app.get(RunRebase), 'rebase').mockImplementation(async () => {
        const moved = (await runs.findRun(KEY))!;
        moved.currentStep = 'checks';
        moved.status = 'waiting';
        await storeRun(runs, moved);
        return 'start';
      });

      await app.get(PipelineService).step('pipeline', KEY);

      expect(clock.now() - Date.UTC(2026, 0, 1)).toBeLessThan(50);
      expect(await app.get(DocumentRepository).latestBody(KEY, 'pipeline_log')).toContain('result: rebase');
      const loops = await app.get(EventRepository).listLoops(run.id);
      expect(loops.map((loop) => loop.counter)).toEqual([REBASE_COUNTER]);
      expect(readLoopDetail(loops[0].detail)?.from).toBe('pipeline');
    } finally {
      await app.close();
    }
  });
});
