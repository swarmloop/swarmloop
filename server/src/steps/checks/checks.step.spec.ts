import 'reflect-metadata';
import { writeFileSync } from 'fs';
import { join } from 'path';
import { returns } from '../../api/run-view/flow/flow';
import { ChecksStopped } from '../../environment/checks/check-pool';
import { RunStop } from '../../agent/run/stop';
import { EnvironmentService } from '../../environment/environment.service';
import { RequiredCheckFailed, RequiredCheckRepeated } from '../../environment/project/environments';
import { DocumentRepository } from '../../history/documents/document.repository';
import { EventRepository } from '../../history/documents/event.repository';
import { readLoopDetail, REBASE_COUNTER } from '../../history/visits/loop-detail';
import { KeptNeedsRepository } from '../../history/stats/kept-needs.repository';
import { VisitRepository } from '../../history/visits/visit.repository';
import type { RunEntity } from '../../history/entities';
import { CheckoutRepository } from '../../history/accounts/checkout.repository';
import { StepEventLog } from '../../history/documents/step-event.log';
import { RunRebase } from '../run-rebase';
import { PipelineService } from '../../pipeline/pipeline.service';
import { storeRun } from '../../testing/store-run.spec-helpers';
import { AppConfig } from '../../config/env/env';
import { ERROR_CODES } from '../../contract/reasons/error-codes';
import { RendererUnavailable } from '../../sandbox/render/renderer-unavailable';
import { getRepositoryToken } from '@nestjs/typeorm';
import type { Repository } from 'typeorm';
import { FlakyTestEntity } from '../../history/stats/flaky-test.entity';
import { FlakyTestRepository } from '../../history/stats/flaky-test.repository';
import { changeFingerprint } from '../../git/change-fingerprint';
import { featureTree, git } from '../implement/implement.step.spec-helpers';
import { booted, failure } from './checks.step.spec-helpers';
import { BacklogRepository } from '../../history/backlog/backlog.repository';
import { seedBacklogTask } from '../shared/questions/question-holds.spec-helpers';

describe('checks step', () => {
  it('moves on with the checks line when every command passes', async () => {
    const { app, runs } = await booted('PROJ-200');
    try {
      jest.spyOn(app.get(EnvironmentService), 'check').mockResolvedValue({ passed: 8, total: 8, flaky: [] });
      const done = await app.get(PipelineService).step('checks', 'PROJ-200');
      expect(done.exitCode).toBe(0);
      const run = await runs.findRun('PROJ-200');
      expect(run?.currentStep).toBe('code-review');
      expect(run?.status).toBe('waiting');
      expect(run?.attemptsChecks).toBe(0);
      expect(await app.get(VisitRepository).latestChecked(run!.id)).toEqual({});
    } finally {
      await app.close();
    }
  });

  it('keeps the peak memory of a check command that was sampled, for the next start of the same check', async () => {
    const { app } = await booted('PROJ-201');
    try {
      const key = { repository: 'billing-api', kind: 'check' as const, name: 'npm test' };
      jest.spyOn(app.get(EnvironmentService), 'check').mockImplementation((place) => {
        place.peaks?.note(key, { sampledAt: new Date().toISOString(), cpuPercent: 40, rssBytes: 8192, source: '0' });
        return Promise.resolve({ passed: 1, total: 1, flaky: [] });
      });
      await app.get(PipelineService).step('checks', 'PROJ-201');
      const kept = app.get(KeptNeedsRepository);
      await kept.load([key]);
      expect(kept.need(key, false).memoryBytes).toBe(8192);
    } finally {
      await app.close();
    }
  });

  describe('a browser check that failed and then passed', () => {
    const flaky = [{ repo: 'billing-api', test: 'e2e', failedLog: 'red', passedLog: 'green' }];

    it('is recorded through the one recorder and the run goes on, with no backlog event for a backlog run', async () => {
      const { app, runs } = await booted('PROJ-210');
      try {
        const backlogId = await seedBacklogTask(app, 'PROJ-210');
        const check = jest
          .spyOn(app.get(EnvironmentService), 'check')
          .mockResolvedValue({ passed: 1, total: 1, flaky });
        await app.get(PipelineService).step('checks', 'PROJ-210');
        expect(await app.get(DocumentRepository).latestBody('PROJ-210', 'flaky')).toBe('flaky: e2e');
        const stored = await app.get<Repository<FlakyTestEntity>>(getRepositoryToken(FlakyTestEntity)).find();
        expect(stored).toMatchObject([
          { runId: 'PROJ-210', project: 'billing-api', repository: 'billing-api', test: 'e2e' },
        ]);
        expect(await app.get(BacklogRepository).events(backlogId, 10)).toEqual([]);
        expect((await runs.findRun('PROJ-210'))?.currentStep).toBe('code-review');
        expect((await runs.findRun('PROJ-210'))?.attemptsChecks).toBe(0);
        expect(check).toHaveBeenCalledTimes(1);
      } finally {
        await app.close();
      }
    });

    it('goes on when the test already has findings on two runs', async () => {
      const { app, runs } = await booted('PROJ-211');
      try {
        jest.spyOn(app.get(EnvironmentService), 'check').mockResolvedValue({ passed: 1, total: 1, flaky });
        const earlier = {
          project: 'billing-api',
          repository: 'billing-api',
          test: 'e2e',
          ref: 'main',
          seed: '',
          failedLog: '',
          passedLog: '',
        };
        for (const runId of ['OTHER-1', 'OTHER-2']) {
          await app.get(FlakyTestRepository).record({ ...earlier, runId, createdAt: '2026-01-01T00:00:00.000Z' });
        }
        await app.get(PipelineService).step('checks', 'PROJ-211');
        const run = await runs.findRun('PROJ-211');
        expect(run?.currentStep).toBe('code-review');
        expect(run?.attemptsChecks).toBe(0);
        expect(await app.get(DocumentRepository).latestBody('PROJ-211', 'flaky')).toBe('flaky: e2e');
      } finally {
        await app.close();
      }
    });
  });

  describe('a read-only repository of the run', () => {
    /** A booted run of `billing-api` and `legacy`, where `legacy` is read only and has an edit of its own. */
    async function withReadOnly(key: string) {
      const made = await booted(key);
      const billingTree = join(made.root, 'worktrees', key, 'billing-api');
      const legacyTree = featureTree(made.root, key, 'legacy');
      await made.app
        .get(DocumentRepository)
        .putDocument((await made.runs.findRun(key))!, 'repos', 'billing-api\nlegacy\n');
      await made.app.get(CheckoutRepository).saveCheckout('billing-api', '', 'git@example.com:acme/billing-api.git');
      await made.app.get(CheckoutRepository).saveCheckout('legacy', '', 'git@example.com:acme/legacy.git');
      jest.spyOn(made.app.get(BacklogRepository), 'readOnlyOfRun').mockResolvedValue(['legacy']);
      writeFileSync(join(legacyTree, 'README'), 'edited in the copy\n');
      return { ...made, billingTree, legacyTree };
    }

    it('runs no command of it, checks only the written repository, and moves on', async () => {
      const { app, runs, billingTree, legacyTree } = await withReadOnly('PROJ-230');
      try {
        const check = jest
          .spyOn(app.get(EnvironmentService), 'check')
          .mockResolvedValue({ passed: 1, total: 1, flaky: [] });
        await app.get(PipelineService).step('checks', 'PROJ-230');
        const run = (await runs.findRun('PROJ-230'))!;
        expect(run.currentStep).toBe('code-review');
        // The copy is mounted for the checks to read; the environment judges no scratch mount, so none of its commands runs.
        expect(check.mock.calls[0][0].mounts.map((mount) => [mount.hostPath, mount.scratch === true])).toEqual([
          [billingTree, false],
          [legacyTree, true],
        ]);
        const checked = await app.get(VisitRepository).latestChecked(run.id);
        expect(Object.keys(checked ?? {})).toEqual(['acme/billing-api']);
      } finally {
        await app.close();
      }
    });

    it('keeps its edits out of the return tree', async () => {
      const { app, runs, billingTree } = await withReadOnly('PROJ-231');
      try {
        jest.spyOn(app.get(EnvironmentService), 'check').mockImplementation(async (place) => {
          if (place.mounts.some((mount) => mount.hostPath === billingTree)) throw new RequiredCheckFailed(failure);
          return { passed: 1, total: 1, flaky: [] };
        });
        await app.get(PipelineService).step('checks', 'PROJ-231');
        const run = (await runs.findRun('PROJ-231'))!;
        expect(run.currentStep).toBe('implement');
        expect(await app.get(DocumentRepository).latestBody('PROJ-231', 'checks_tree')).toBe(
          await changeFingerprint(billingTree),
        );
      } finally {
        await app.close();
      }
    });
  });

  it('returns to implement with every failed command and counts the return', async () => {
    const { app, runs } = await booted('PROJ-201');
    try {
      jest
        .spyOn(app.get(EnvironmentService), 'check')
        .mockRejectedValue(
          new RequiredCheckFailed(failure, [
            { repo: 'billing-api', command: 'npm run lint', tail: '$ npm run lint\nerror: no-unused-vars' },
          ]),
        );
      const done = await app.get(PipelineService).step('checks', 'PROJ-201');
      expect(done.exitCode).toBe(0);
      const run = (await runs.findRun('PROJ-201'))!;
      expect(run.currentStep).toBe('implement');
      expect(run.status).toBe('waiting');
      expect(run.attemptsChecks).toBe(1);
      expect(returns(run)).toEqual([{ counter: 'checks', count: 1, from: 'checks', to: 'implement' }]);
      const [loop] = await app.get(EventRepository).listLoops(run.id);
      expect(readLoopDetail(loop.detail)).toEqual({ commands: ['npm run lint'] });
      expect(await app.get(VisitRepository).latestChecked(run.id)).toBeNull();
      const issues = JSON.parse((await app.get(DocumentRepository).latestBody('PROJ-201', 'issues')) ?? '[]');
      expect(issues).toHaveLength(1);
      expect(issues[0].body).toContain('$ npm run lint');
      expect(issues[0].body).toContain('$ npm run typecheck');
      expect(issues[0].failed).toEqual([
        { repo: 'billing-api', command: 'npm run lint', tail: '$ npm run lint\nerror: no-unused-vars' },
      ]);
      expect(await app.get(DocumentRepository).latestBody('PROJ-201', 'return')).toBe(`## checks\n${failure}\n`);
      expect(await app.get(DocumentRepository).latestBody('PROJ-201', 'checks_tree')).not.toBeNull();
    } finally {
      await app.close();
    }
  });

  it('returns the same way as a review does: implement continues with the failures in its prompt', async () => {
    const { app, agent } = await booted('PROJ-202');
    try {
      jest.spyOn(app.get(EnvironmentService), 'check').mockRejectedValue(new RequiredCheckFailed(failure));
      await app.get(PipelineService).step('checks', 'PROJ-202');
      await app.get(PipelineService).step('implement', 'PROJ-202');
      const prompt = (agent.mock.calls[0]?.[0] as { prompt: string }).prompt;
      expect(prompt).toContain('$ npm run lint');
      expect(prompt).toContain('$ npm run typecheck');
    } finally {
      await app.close();
    }
  });

  it('blocks the run when its own check gate repeats a failure', async () => {
    const { app, runs } = await booted('PROJ-96');
    try {
      const reason = 'billing-api: npm test failed again on unchanged files after a relaunch';
      jest.spyOn(app.get(EnvironmentService), 'check').mockRejectedValue(new RequiredCheckRepeated(reason, failure));
      await app.get(PipelineService).step('checks', 'PROJ-96');
      const run = await runs.findRun('PROJ-96');
      expect(run?.status).toBe('failed');
      expect(run?.currentStep).toBe('checks');
      expect(run?.attemptsChecks).toBe(0);
      expect(await app.get(DocumentRepository).latestBody('PROJ-96', 'return')).toBe(`## checks\n${failure}\n`);
      expect(await app.get(DocumentRepository).latestBody('PROJ-96', 'checks_tree')).not.toBeNull();
    } finally {
      await app.close();
    }
  });

  it('ends blocked with the stop note and stores no pass or return when a Stop took the commands out of the line', async () => {
    const { app, runs } = await booted('PROJ-205');
    try {
      jest.spyOn(app.get(EnvironmentService), 'check').mockImplementation(() => {
        app.get(RunStop).halt('PROJ-205', {});
        return Promise.reject(new ChecksStopped());
      });
      await app.get(PipelineService).step('checks', 'PROJ-205');
      const run = (await runs.findRun('PROJ-205')) as RunEntity;
      expect([run.status, run.currentStep, run.attemptsChecks]).toEqual(['stopped', 'checks', 0]);
      const documents = app.get(DocumentRepository);
      expect(await documents.latestBody('PROJ-205', 'return')).toBeNull();
      expect(await documents.latestBody('PROJ-205', 'checks_pass:billing-api')).toBeNull();
    } finally {
      await app.close();
    }
  });

  it('fails the step on an infrastructure error and retries it', async () => {
    const { app, runs } = await booted('PROJ-203');
    try {
      jest.spyOn(app.get(EnvironmentService), 'check').mockRejectedValue(new Error('sandbox unavailable'));
      const done = await app.get(PipelineService).step('checks', 'PROJ-203');
      expect(done.exitCode).toBe(1);
      expect(done.message).toContain('sandbox unavailable');
      const run = (await runs.findRun('PROJ-203')) as RunEntity;
      expect([run.status, run.currentStep]).toEqual(['failed', 'checks']);
    } finally {
      await app.close();
    }
  });

  it('waits for the renderer, with its next try and no return, when it is down during a browser check', async () => {
    const { app, runs } = await booted('PROJ-206');
    try {
      jest.spyOn(app.get(EnvironmentService), 'check').mockRejectedValue(new RendererUnavailable('connection refused'));
      await app.get(PipelineService).step('checks', 'PROJ-206');
      const run = (await runs.findRun('PROJ-206')) as RunEntity;
      expect([run.status, run.currentStep, run.attemptsChecks]).toEqual(['waiting', 'checks', 0]);
      const reason = JSON.parse(run.stateReason ?? '{}') as { code: string; message: string };
      expect(reason.code).toBe(ERROR_CODES.DOCKER_UNAVAILABLE);
      expect(reason.message).toContain('the renderer did not answer: connection refused');
      expect(reason.message).toContain('next try at');
      expect(await app.get(DocumentRepository).latestBody('PROJ-206', 'return')).toBeNull();
    } finally {
      await app.close();
    }
  });

  it('is the only step that runs the checks: implement and implement-improve start no check container', async () => {
    const { app, runs } = await booted('PROJ-204');
    try {
      const check = jest.spyOn(app.get(EnvironmentService), 'check');
      const run = (await runs.findRun('PROJ-204'))!;
      run.currentStep = 'implement';
      await storeRun(runs, run);
      await app.get(PipelineService).step('implement', 'PROJ-204');
      await app.get(PipelineService).step('implement-improve', 'PROJ-204');
      expect(check).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  describe('a run whose work no longer merges into its target', () => {
    /** A booted run whose origin is stored, so the target is fetched, with the clone that moves it. */
    async function targeted(key: string) {
      const made = await booted(key);
      const clone = join(made.root, 'billing-api');
      git(clone, ['config', 'user.email', 'dev@example.com']);
      git(clone, ['config', 'user.name', 'Dev']);
      await made.app
        .get(CheckoutRepository)
        .saveCheckout('billing-api', '', git(clone, ['remote', 'get-url', 'origin']));
      const check = jest
        .spyOn(made.app.get(EnvironmentService), 'check')
        .mockResolvedValue({ passed: 1, total: 1, flaky: [] });
      const tree = join(made.root, 'worktrees', key, 'billing-api');
      return { ...made, clone, tree, check };
    }

    /** Main of the origin gains a commit that writes `file`. */
    function moveTarget(clone: string, file: string): void {
      writeFileSync(join(clone, file), 'moved\n');
      git(clone, ['add', file]);
      git(clone, ['commit', '-m', `move ${file}`]);
      git(clone, ['push', 'origin', 'main']);
    }

    async function activities(app: Awaited<ReturnType<typeof booted>>['app'], run: RunEntity): Promise<string[]> {
      const { events } = await app.get(StepEventLog).page(run.id, { limit: 500 });
      return events.flatMap((event) => (event.kind === 'activity.started' ? [event.title] : []));
    }

    it('moves a run whose uncommitted work does not merge into its moved target, runs no check, and sends the conflict to implement', async () => {
      const { app, runs, clone, tree, check } = await targeted('PROJ-220');
      try {
        moveTarget(clone, 'README');
        writeFileSync(join(tree, 'README'), 'edited here\n');
        await app.get(PipelineService).step('checks', 'PROJ-220');
        const run = (await runs.findRun('PROJ-220'))!;
        expect(check).not.toHaveBeenCalled();
        expect(run.attemptsPipeline).toBe(1);
        expect(run.currentStep).toBe('implement');
        const loops = (await app.get(EventRepository).listLoops(run.id)).filter(
          (loop) => loop.counter === REBASE_COUNTER,
        );
        expect(loops.map((loop) => readLoopDetail(loop.detail))).toEqual([{ from: 'checks', to: 'implement' }]);
      } finally {
        await app.close();
      }
    });

    it('a checks visit that moves a conflicting run shows a rebase line from checks to implement and no CI line', async () => {
      const { app, runs, clone, tree } = await targeted('PROJ-229');
      try {
        moveTarget(clone, 'README');
        writeFileSync(join(tree, 'README'), 'edited here\n');
        await app.get(PipelineService).step('checks', 'PROJ-229');
        const run = (await runs.findRun('PROJ-229'))!;
        const loops = await app.get(EventRepository).listLoops(run.id);
        const edges = returns(run, loops, []);
        expect(edges.map((edge) => edge.counter)).toEqual(['rebase']);
        expect(edges[0]).toMatchObject({
          counter: 'rebase',
          count: 1,
          from: 'checks',
          to: 'implement',
          words: 'The target branch moved and the run was rebased; the conflict went to implement',
        });
      } finally {
        await app.close();
      }
    });

    it('runs the checks on a head that is only behind its target and merges into it', async () => {
      const { app, runs, clone, tree, check } = await targeted('PROJ-221');
      try {
        moveTarget(clone, 'other.txt');
        const head = git(tree, ['rev-parse', 'HEAD']);
        await app.get(PipelineService).step('checks', 'PROJ-221');
        const run = (await runs.findRun('PROJ-221'))!;
        expect(check).toHaveBeenCalledTimes(1);
        expect(run.attemptsPipeline).toBe(0);
        expect(git(tree, ['rev-parse', 'HEAD'])).toBe(head);
        expect(await app.get(EventRepository).listLoops(run.id)).toEqual([]);
      } finally {
        await app.close();
      }
    });

    it('resumes checks after a clean move', async () => {
      const { app, runs, clone, tree, check } = await targeted('PROJ-222');
      try {
        moveTarget(clone, 'README');
        writeFileSync(join(tree, 'README'), 'edited here\n');
        jest.spyOn(app.get(RunRebase), 'rebase').mockResolvedValue('resume');
        const done = await app.get(PipelineService).step('checks', 'PROJ-222');
        const run = (await runs.findRun('PROJ-222'))!;
        expect(done.resume).toBe(true);
        expect(check).not.toHaveBeenCalled();
        const loops = (await app.get(EventRepository).listLoops(run.id)).filter(
          (loop) => loop.counter === REBASE_COUNTER,
        );
        expect(loops.map((loop) => readLoopDetail(loop.detail))).toEqual([{ from: 'checks', to: 'checks' }]);
      } finally {
        await app.close();
      }
    });

    it('checks as today a repository whose target branch cannot be fetched, and names the reason in the visit', async () => {
      const { app, runs, check } = await targeted('PROJ-223');
      try {
        const stored = (await runs.findRun('PROJ-223'))!;
        stored.prompt = `${stored.prompt ?? ''}\nbranch: no-such-branch\n`;
        await storeRun(runs, stored);
        await app.get(PipelineService).step('checks', 'PROJ-223');
        const run = (await runs.findRun('PROJ-223'))!;
        expect(check).toHaveBeenCalledTimes(1);
        expect(await activities(app, run)).toContain(
          'billing-api: target branch not checked (billing-api has no origin/no-such-branch); checks run on the current head',
        );
      } finally {
        await app.close();
      }
    });

    it('names a repository without an origin in the visit and checks it', async () => {
      const { app, runs } = await booted('PROJ-224');
      try {
        await app.get(CheckoutRepository).saveCheckout('billing-api', '', '');
        const check = jest
          .spyOn(app.get(EnvironmentService), 'check')
          .mockResolvedValue({ passed: 1, total: 1, flaky: [] });
        await app.get(PipelineService).step('checks', 'PROJ-224');
        const run = (await runs.findRun('PROJ-224'))!;
        expect(check).toHaveBeenCalledTimes(1);
        expect(await activities(app, run)).toContain(
          'billing-api: target branch not checked (it has no origin); checks run on the current head',
        );
      } finally {
        await app.close();
      }
    });

    it('stops at the rebase limit before any check', async () => {
      const { app, runs, clone, tree, check } = await targeted('PROJ-225');
      try {
        moveTarget(clone, 'README');
        writeFileSync(join(tree, 'README'), 'edited here\n');
        const limit = app.get(AppConfig).env.MAX_PIPELINE_RETURNS;
        const stored = (await runs.findRun('PROJ-225'))!;
        stored.attemptsPipeline = limit;
        await storeRun(runs, stored);
        await app.get(PipelineService).step('checks', 'PROJ-225');
        const run = (await runs.findRun('PROJ-225'))!;
        expect(check).not.toHaveBeenCalled();
        expect(run.stateReason).toContain(`automatic rebase limit reached after ${limit} automatic rebases`);
        expect(run.attemptsPipeline).toBe(limit);
      } finally {
        await app.close();
      }
    });
  });
});
