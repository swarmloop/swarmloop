import 'reflect-metadata';
import { existsSync, mkdirSync, writeFileSync } from 'fs';
import { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { returns } from '../../api/run-view/flow/flow';
import { ARTIFACTS } from '../contract/artifacts';
import { attachmentsDir, checkFilesDir, imagesDir } from '../../history/files/run-paths';
import { ChecksStopped } from '../../environment/checks/check-pool';
import { EnvironmentService } from '../../environment/environment.service';
import { RequiredCheckFailed, RequiredCheckRepeated } from '../../environment/project/environments';
import { DocumentRepository } from '../../history/documents/document.repository';
import { EventRepository } from '../../history/documents/event.repository';
import { readLoopDetail, REBASE_COUNTER } from '../../history/visits/loop-detail';
import { KeptNeedsRepository } from '../../history/stats/kept-needs.repository';
import { VisitRepository } from '../../history/visits/visit.repository';
import type { RunEntity } from '../../history/entities';
import { RunRepository } from '../../history/runs/run.repository';
import { CheckoutRepository } from '../../history/accounts/checkout.repository';
import { StepEventLog } from '../../history/documents/step-event.log';
import { RunRebase } from '../run-rebase';
import { PipelineService } from '../../pipeline/pipeline.service';
import { issueOf } from '../shared/visits/handoff';
import { boot, featureTree, reply, result, seed, writeEnv } from '../implement/implement.step.spec-helpers';
import { storeRun } from '../../testing/store-run.spec-helpers';
import { AppConfig } from '../../config/env/env';
import { ERROR_CODES } from '../../contract/reasons/error-codes';
import { SwarmloopError } from '../../core/errors/swarmloop-error';
import { RendererUnavailable } from '../../sandbox/render/renderer-unavailable';
import { FakeScreenCapture } from '../../testing/fakes/fake-screen-capture';
import { SCREEN_CAPTURE, type ScreenCapture } from '../shared/screens/screen-capture';
import { getRepositoryToken } from '@nestjs/typeorm';
import type { Repository } from 'typeorm';
import { FlakyTestEntity } from '../../history/stats/flaky-test.entity';
import { FlakyTestRepository } from '../../history/stats/flaky-test.repository';
import { git } from '../implement/implement.step.spec-helpers';
import { BacklogRepository } from '../../history/backlog/backlog.repository';
import { seedBacklogTask } from '../shared/questions/question-holds.spec-helpers';

const failure =
  'billing-api: required check failed (exit 1):\n$ npm run lint\nerror: no-unused-vars\n\n' +
  'billing-api: required check failed (exit 2):\n$ npm run typecheck\nCannot find module ../shared/repo-names';

async function booted(key: string) {
  const root = await mkdtemp(join(tmpdir(), 'swarmloop-checks-'));
  await writeEnv(root);
  featureTree(root, key, 'billing-api');
  const agent = jest.fn().mockResolvedValue(result(reply));
  const app = await boot(root, agent);
  await seed(app, key, 'approve');
  const runs = app.get(RunRepository);
  const run = (await runs.findRun(key))!;
  run.currentStep = 'checks';
  await storeRun(runs, run);
  return { app, runs, agent, root };
}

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

  it('passes the commands of the returned issues to the checks', async () => {
    const { app, runs } = await booted('PROJ-205');
    try {
      const failed = { repo: 'billing-api', command: 'npm test --prefix server', tail: 'red' };
      await app
        .get(DocumentRepository)
        .putDocument(
          (await runs.findRun('PROJ-205'))!,
          'issues',
          JSON.stringify([issueOf('checks', 'failed', 'x', [failed])]),
        );
      const check = jest
        .spyOn(app.get(EnvironmentService), 'check')
        .mockResolvedValue({ passed: 1, total: 1, flaky: [] });
      await app.get(PipelineService).step('checks', 'PROJ-205');
      expect(check).toHaveBeenCalledWith(expect.anything(), [failed]);
    } finally {
      await app.close();
    }
  });

  it('returns to implement with every failed command and counts the return', async () => {
    const { app, runs } = await booted('PROJ-201');
    try {
      jest.spyOn(app.get(EnvironmentService), 'check').mockImplementation(async (input) => {
        await app.get(DocumentRepository).putDocument(input.run, 'return', `## checks\n${failure}\n`);
        throw new RequiredCheckFailed(failure, [
          { repo: 'billing-api', command: 'npm run lint', tail: '$ npm run lint\nerror: no-unused-vars' },
        ]);
      });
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
    } finally {
      await app.close();
    }
  });

  it('returns the same way as a review does: implement continues with the failures in its prompt', async () => {
    const { app, agent } = await booted('PROJ-202');
    try {
      jest.spyOn(app.get(EnvironmentService), 'check').mockImplementation(async (input) => {
        await app.get(DocumentRepository).putDocument(input.run, 'return', `## checks\n${failure}\n`);
        throw new RequiredCheckFailed(failure);
      });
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
      jest.spyOn(app.get(EnvironmentService), 'check').mockRejectedValue(new RequiredCheckRepeated(reason));
      await app.get(PipelineService).step('checks', 'PROJ-96');
      const run = await runs.findRun('PROJ-96');
      expect(run?.status).toBe('failed');
      expect(run?.currentStep).toBe('checks');
      expect(run?.attemptsChecks).toBe(0);
    } finally {
      await app.close();
    }
  });

  it('ends blocked with the stop note and stores no pass or return when a Stop took the commands out of the line', async () => {
    const { app, runs } = await booted('PROJ-205');
    try {
      jest.spyOn(app.get(EnvironmentService), 'check').mockRejectedValue(new ChecksStopped());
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

  describe('screens', () => {
    const manifest = {
      version: 1,
      image: 'node:22',
      screens: {
        serve: 'npm start',
        url: 'http://localhost:3000',
        pages: [
          { name: 'overview', path: '/', sizes: [{ width: 20, height: 10 }] },
          { name: 'run', path: '/runs/a', sizes: [{ width: 20, height: 10 }] },
        ],
      },
    };

    type Look = { page: string; picture: string; state?: string; width?: number; height?: number };

    /**
     * A booted run whose branch names screens and changes `changed`, whose brief asked to check `pages`, with the checks
     * passing. A run given `looks` has a plan result that approves them, with their picture in the run's attachments.
     */
    async function screensRun(key: string, changed: string, pages: string[] = ['overview'], looks: Look[] = []) {
      const booting = await booted(key);
      const run = (await booting.runs.findRun(key))!;
      await booting.app.get(DocumentRepository).putDocument(run, 'check_pages', JSON.stringify(pages));
      if (looks.length > 0) {
        const config = booting.app.get(AppConfig);
        mkdirSync(attachmentsDir(config, key), { recursive: true });
        writeFileSync(join(attachmentsDir(config, key), 'look.png'), 'png');
        const planResult = ARTIFACTS.planResult.format({
          summary: [],
          plan: ['Do it'],
          questions: [],
          contract: [],
          tasks: [],
          keep: [],
          approvedLooks: looks,
        });
        await booting.app.get(DocumentRepository).putDocument(run, ARTIFACTS.planResult.kind, planResult);
      }
      const tree = join(booting.root, 'worktrees', key, 'billing-api');
      writeFileSync(join(tree, '.swarmloop.json'), JSON.stringify(manifest));
      mkdirSync(join(tree, changed, '..'), { recursive: true });
      writeFileSync(join(tree, changed), 'export const page = 1;\n');
      git(tree, ['add', '.']);
      git(tree, ['-c', 'user.email=a@b.c', '-c', 'user.name=A', 'commit', '-m', 'page']);
      const check = jest
        .spyOn(booting.app.get(EnvironmentService), 'check')
        .mockResolvedValue({ passed: 1, total: 1, flaky: [] });
      const capture = jest.spyOn(booting.app.get<ScreenCapture>(SCREEN_CAPTURE), 'capturePages');
      const fake = new FakeScreenCapture(booting.app.get(AppConfig));
      capture.mockImplementation((input) => fake.capturePages(input));
      return { ...booting, check, capture, fake };
    }

    it('captures the pages the brief named after the checks passed, as round of the attempt', async () => {
      const { app, runs, check, capture } = await screensRun('PROJ-210', 'src/overview/page.ts');
      try {
        await app.get(PipelineService).step('checks', 'PROJ-210');
        expect(capture).toHaveBeenCalledTimes(1);
        expect(capture.mock.calls[0]?.[0]).toMatchObject({
          key: 'PROJ-210',
          step: 'checks',
          round: '1',
          pages: ['overview'],
        });
        expect(check.mock.invocationCallOrder[0]).toBeLessThan(capture.mock.invocationCallOrder[0] ?? 0);
        expect((await runs.findRun('PROJ-210'))?.currentStep).toBe('code-review');
      } finally {
        await app.close();
      }
    });

    it('captures nothing when the brief names no page although the change touches dashboard files', async () => {
      const { app, capture } = await screensRun('PROJ-211', 'src/overview/page.ts', []);
      try {
        await app.get(PipelineService).step('checks', 'PROJ-211');
        expect(capture).not.toHaveBeenCalled();
      } finally {
        await app.close();
      }
    });

    it('captures only the run page when the brief names it', async () => {
      const { app, capture } = await screensRun('PROJ-215', 'src/billing/invoice.ts', ['run']);
      try {
        await app.get(PipelineService).step('checks', 'PROJ-215');
        expect(capture).toHaveBeenCalledTimes(1);
        expect(capture.mock.calls[0]?.[0]).toMatchObject({ pages: ['run'] });
      } finally {
        await app.close();
      }
    });

    it('makes no capture call for a project without screens', async () => {
      const { app } = await booted('PROJ-212');
      try {
        jest.spyOn(app.get(EnvironmentService), 'check').mockResolvedValue({ passed: 1, total: 1, flaky: [] });
        const capture = jest.spyOn(app.get<ScreenCapture>(SCREEN_CAPTURE), 'capturePages');
        await app.get(PipelineService).step('checks', 'PROJ-212');
        expect(capture).not.toHaveBeenCalled();
      } finally {
        await app.close();
      }
    });

    it('returns to implement with the capture log as a failed check named screens', async () => {
      const { app, runs, fake } = await screensRun('PROJ-213', 'src/overview/page.ts');
      try {
        fake.failWith = 'font "Plex Sans" did not load';
        await app.get(PipelineService).step('checks', 'PROJ-213');
        const run = (await runs.findRun('PROJ-213'))!;
        expect([run.currentStep, run.attemptsChecks]).toEqual(['implement', 1]);
        const issues = JSON.parse((await app.get(DocumentRepository).latestBody('PROJ-213', 'issues')) ?? '[]');
        expect(issues[0].body).toContain('font "Plex Sans" did not load');
        expect(issues[0].failed).toEqual([
          { repo: 'billing-api', command: 'screens', tail: 'font "Plex Sans" did not load' },
        ]);
      } finally {
        await app.close();
      }
    });

    it('does not return a change in the former mockups folder: the server checks run and the step goes on', async () => {
      const { app, runs, check } = await screensRun('PROJ-216', 'design/mockups/overview.html', []);
      try {
        await app.get(PipelineService).step('checks', 'PROJ-216');
        const run = (await runs.findRun('PROJ-216'))!;
        expect([run.currentStep, run.attemptsChecks]).toEqual(['code-review', 0]);
        expect(await app.get(DocumentRepository).latestBody('PROJ-216', 'issues')).toBeFalsy();
        expect(check).toHaveBeenCalled();
      } finally {
        await app.close();
      }
    });

    it('returns to implement with a failed check named looks when a state look has no screenshot of the browser test', async () => {
      const look = {
        page: 'overview',
        picture: '/work/brief/attachments/look.png',
        state: 'menu-open',
        width: 20,
        height: 10,
      };
      const { app, runs } = await screensRun('PROJ-217', 'src/overview/page.ts', ['overview'], [look]);
      try {
        await app.get(PipelineService).step('checks', 'PROJ-217');
        const run = (await runs.findRun('PROJ-217'))!;
        expect([run.currentStep, run.attemptsChecks]).toEqual(['implement', 1]);
        const issues = JSON.parse((await app.get(DocumentRepository).latestBody('PROJ-217', 'issues')) ?? '[]');
        expect(issues[0].body).toContain('looks/overview/menu-open-20x10-light.png');
        expect(issues[0].body).toContain("browser test saves a state's screenshot in its check's artifacts folder");
        expect(issues[0].failed).toEqual([
          {
            repo: 'billing-api',
            command: 'looks',
            tail: expect.stringContaining('looks/overview/menu-open-20x10-light.png'),
          },
        ]);
        const capturedPage = join(imagesDir(app.get(AppConfig), 'PROJ-217'), 'checks', '1', 'overview-20x10-light.png');
        expect(existsSync(capturedPage)).toBe(true);
      } finally {
        await app.close();
      }
    });

    it('goes on to code-review when a page look has its page screenshot in this round', async () => {
      const look = { page: 'overview', picture: '/work/brief/attachments/look.png' };
      const { app, runs } = await screensRun('PROJ-218', 'src/overview/page.ts', ['overview'], [look]);
      try {
        await app.get(PipelineService).step('checks', 'PROJ-218');
        expect((await runs.findRun('PROJ-218'))?.currentStep).toBe('code-review');
      } finally {
        await app.close();
      }
    });

    it('asks the checks to run the browser checks on every visit while the run has a state look', async () => {
      const look = {
        page: 'overview',
        picture: '/work/brief/attachments/look.png',
        state: 'menu-open',
        width: 20,
        height: 10,
      };
      const { app, check } = await screensRun('PROJ-220', 'src/overview/page.ts', ['overview'], [look]);
      try {
        await app.get(PipelineService).step('checks', 'PROJ-220');
        expect(check.mock.calls[0]?.[0]).toMatchObject({ stateLooks: true });
      } finally {
        await app.close();
      }
    });

    it("goes on to code-review when a state look's screenshot is in the browser test's attempt", async () => {
      const look = {
        page: 'overview',
        picture: '/work/brief/attachments/look.png',
        state: 'menu-open',
        width: 20,
        height: 10,
      };
      const { app, runs } = await screensRun('PROJ-219', 'src/overview/page.ts', ['overview'], [look]);
      try {
        const shot = join(
          checkFilesDir(app.get(AppConfig), 'PROJ-219'),
          '1',
          'billing-api',
          '1',
          'looks/overview/menu-open-20x10-light.png',
        );
        mkdirSync(join(shot, '..'), { recursive: true });
        writeFileSync(shot, 'png');
        await app.get(PipelineService).step('checks', 'PROJ-219');
        expect((await runs.findRun('PROJ-219'))?.currentStep).toBe('code-review');
      } finally {
        await app.close();
      }
    });

    it('does not catch an unreachable renderer: the run waits for docker with its next try', async () => {
      const { app, runs, capture } = await screensRun('PROJ-214', 'src/overview/page.ts');
      try {
        capture.mockRejectedValue(new SwarmloopError('renderer is down', { code: ERROR_CODES.DOCKER_UNAVAILABLE }));
        await app.get(PipelineService).step('checks', 'PROJ-214');
        const run = (await runs.findRun('PROJ-214'))!;
        expect(run.status).toBe('waiting');
        expect(run.currentStep).toBe('checks');
        expect(run.attemptsChecks).toBe(0);
        expect(JSON.parse(run.stateReason ?? '{}')).toMatchObject({ code: 'DOCKER_UNAVAILABLE' });
      } finally {
        await app.close();
      }
    });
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
