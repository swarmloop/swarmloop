import 'reflect-metadata';
import { existsSync, mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import type { CheckAnswer } from '../../agent-result/definitions/plan/research';
import { ARTIFACTS } from '../contract/artifacts';
import { attachmentsDir, checkFilesDir, imagesDir } from '../../history/files/run-paths';
import { EnvironmentService } from '../../environment/environment.service';
import { RequiredCheckFailed } from '../../environment/project/environments';
import { changeFingerprint } from '../../git/change-fingerprint';
import { captureTree } from '../../git/worktree-tree';
import { DocumentRepository } from '../../history/documents/document.repository';
import { EventRepository } from '../../history/documents/event.repository';
import { readLoopDetail } from '../../history/visits/loop-detail';
import { PipelineService } from '../../pipeline/pipeline.service';
import { latestReturnedNotes } from '../shared/visits/handoff';
import { git, seed } from '../implement/implement.step.spec-helpers';
import { AppConfig } from '../../config/env/env';
import { ERROR_CODES } from '../../contract/reasons/error-codes';
import { SwarmloopError } from '../../core/errors/swarmloop-error';
import { FakeScreenCapture } from '../../testing/fakes/fake-screen-capture';
import { SCREEN_CAPTURE, type ScreenCapture } from '../shared/screens/screen-capture';
import { briefFolderPath } from '../../core/files/brief-folders';
import { RunRepository } from '../../history/runs/run.repository';
import { storeRun } from '../../testing/store-run.spec-helpers';
import { booted, failure } from './checks.step.spec-helpers';

describe('checks step', () => {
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
    async function screensRun(
      key: string,
      changed: string,
      pages: string[] = ['overview'],
      looks: Look[] = [],
      answers: CheckAnswer[] = [],
    ) {
      const booting = await booted(key);
      const run = (await booting.runs.findRun(key))!;
      await booting.app.get(DocumentRepository).putDocument(run, 'check_pages', JSON.stringify(pages));
      // Research records the brief's pages and the answers it checks.
      const research = ARTIFACTS.researchResult.format({
        summary: [],
        questions: [],
        impact: [],
        checkPages: pages,
        checkAnswers: answers,
      });
      await booting.app.get(DocumentRepository).putDocument(run, ARTIFACTS.researchResult.kind, research);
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
      const check = jest.spyOn(booting.app.get(EnvironmentService), 'check').mockImplementation(async (input) => {
        // The checks ask once, with the trees they captured, whether a state look is held, as the environment does.
        await input.stateLooksAt?.({});
        return { passed: 1, total: 1, flaky: [] };
      });
      const capture = jest.spyOn(booting.app.get<ScreenCapture>(SCREEN_CAPTURE), 'capturePages');
      const fake = new FakeScreenCapture(booting.app.get(AppConfig));
      capture.mockImplementation((input) => fake.capturePages(input));
      return { ...booting, check, capture, fake, tree };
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

    it('hands the answers the research recorded, and the version of the screens read, to the capture', async () => {
      const answers: CheckAnswer[] = [{ page: 'overview', method: 'GET', path: '/api/gone', status: 404 }];
      const { app, capture } = await screensRun('PROJ-216', 'src/overview/page.ts', ['overview'], [], answers);
      try {
        await app.get(PipelineService).step('checks', 'PROJ-216');
        expect(capture.mock.calls[0]?.[0]).toMatchObject({
          named: answers,
          version: expect.stringMatching(/^the last commit \([0-9a-f]{7}\)$/),
        });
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

    /** The tree the checks captured for the repository at `tree`, as `environments.check` hands it out. */
    async function capturedAs(tree: string): Promise<Record<string, string>> {
      return { [tree]: (await captureTree(tree))!.tree };
    }

    it('captures the uncommitted edit of the screens, as the tree under test has it', async () => {
      const { app, capture, tree } = await screensRun('PROJ-240', 'src/overview/page.ts');
      try {
        writeFileSync(
          join(tree, '.swarmloop.json'),
          JSON.stringify({ ...manifest, screens: { ...manifest.screens, serve: 'npm run dev' } }),
        );
        await app.get(PipelineService).step('checks', 'PROJ-240');
        expect(capture.mock.calls[0]?.[0]?.environment.screens?.serve).toBe('npm run dev');
      } finally {
        await app.close();
      }
    });

    it('fails before any capture when a checked page is taken out of screens.pages, with the two ways on', async () => {
      const { app, runs, check, capture, tree } = await screensRun('PROJ-241', 'src/overview/page.ts', [
        'overview',
        'run',
      ]);
      try {
        writeFileSync(
          join(tree, '.swarmloop.json'),
          JSON.stringify({ ...manifest, screens: { ...manifest.screens, pages: [manifest.screens.pages[1]] } }),
        );
        check.mockResolvedValue({ passed: 1, total: 1, flaky: [], trees: await capturedAs(tree) });
        await app.get(PipelineService).step('checks', 'PROJ-241');
        expect(capture).not.toHaveBeenCalled();
        const run = (await runs.findRun('PROJ-241'))!;
        expect([run.currentStep, run.attemptsChecks]).toEqual(['implement', 1]);
        const issues = JSON.parse((await app.get(DocumentRepository).latestBody('PROJ-241', 'issues')) ?? '[]');
        expect(issues[0].body).toContain('the checked pages overview are not named in screens.pages');
        expect(issues[0].body).toContain('(read from billing-api: the tree as it is (');
        expect(issues[0].body).toContain('Put them back in screens.pages, or have the plan take them off');
        await app.get(DocumentRepository).putDocument(run, 'check_pages', JSON.stringify(['run']));
        await app.get(PipelineService).step('checks', 'PROJ-241');
        expect(capture).toHaveBeenCalledTimes(1);
        expect(capture.mock.calls[0]?.[0]).toMatchObject({ pages: ['run'] });
        expect((await runs.findRun('PROJ-241'))?.currentStep).toBe('code-review');
      } finally {
        await app.close();
      }
    });

    it('fails before any capture when the screens block is removed while a checked page is named', async () => {
      const { app, runs, check, capture, tree } = await screensRun('PROJ-242', 'src/overview/page.ts');
      try {
        writeFileSync(join(tree, '.swarmloop.json'), JSON.stringify({ version: 1, image: 'node:22' }));
        check.mockResolvedValue({ passed: 1, total: 1, flaky: [], trees: await capturedAs(tree) });
        await app.get(PipelineService).step('checks', 'PROJ-242');
        expect(capture).not.toHaveBeenCalled();
        const run = (await runs.findRun('PROJ-242'))!;
        expect([run.currentStep, run.attemptsChecks]).toEqual(['implement', 1]);
        const issues = JSON.parse((await app.get(DocumentRepository).latestBody('PROJ-242', 'issues')) ?? '[]');
        expect(issues[0].body).toContain('the checked pages overview are not named in screens.pages');
        expect(issues[0].body).toContain('(read from billing-api: the tree as it is (');
        expect(issues[0].body).toContain('Put them back in screens.pages, or have the plan take them off');
      } finally {
        await app.close();
      }
    });

    /** The screens of the manifest without the pages `drop` names, written to the tree of the run, as the checks read them. */
    function screensWithout(tree: string, drop: string) {
      const pages = manifest.screens.pages.filter((page) => page.name !== drop);
      writeFileSync(
        join(tree, '.swarmloop.json'),
        JSON.stringify({ ...manifest, screens: { ...manifest.screens, pages } }),
      );
    }

    // A picture of the epic is named as the epic's own brief attachments, the way its plan names it.
    const epicLook = { page: 'run', picture: `${briefFolderPath('attachments')}/look.png` };

    /** Makes the run a part of epic EPIC-60, whose plan approves `looks`, the pictures in the epic's attachments. */
    async function partOf(app: Awaited<ReturnType<typeof booted>>['app'], key: string, looks: Look[]) {
      await seed(app, 'EPIC-60', null);
      const runs = app.get(RunRepository);
      const epic = (await runs.findRun('EPIC-60'))!;
      const config = app.get(AppConfig);
      mkdirSync(attachmentsDir(config, 'EPIC-60'), { recursive: true });
      writeFileSync(join(attachmentsDir(config, 'EPIC-60'), 'look.png'), 'png');
      const planResult = ARTIFACTS.planResult.format({
        summary: [],
        plan: ['Do it'],
        questions: [],
        contract: [],
        tasks: [],
        keep: [],
        approvedLooks: looks,
      });
      await app.get(DocumentRepository).putDocument(epic, ARTIFACTS.planResult.kind, planResult);
      const part = (await runs.findRun(key))!;
      part.parentRunId = epic.id;
      await storeRun(runs, part);
    }

    it("leaves out a checked page that only the epic's approved picture names, and says so, when the brief does not name it", async () => {
      const { app, runs, check, capture, tree } = await screensRun('PROJ-250', 'src/overview/page.ts', [
        'overview',
        'run',
      ]);
      try {
        await partOf(app, 'PROJ-250', [epicLook]);
        const run = (await runs.findRun('PROJ-250'))!;
        await app
          .get(DocumentRepository)
          .putDocument(
            run,
            ARTIFACTS.researchResult.kind,
            ARTIFACTS.researchResult.format({ summary: [], questions: [], impact: [], checkPages: ['overview'] }),
          );
        screensWithout(tree, 'run');
        check.mockResolvedValue({ passed: 1, total: 1, flaky: [], trees: await capturedAs(tree) });
        const outcome = await app.get(PipelineService).step('checks', 'PROJ-250');
        expect(capture).toHaveBeenCalledTimes(1);
        expect(capture.mock.calls[0]?.[0]).toMatchObject({ pages: ['overview'] });
        expect((await runs.findRun('PROJ-250'))?.currentStep).toBe('code-review');
        expect(outcome.message).toContain(
          "left out the checked pages run for this part: no screens name them, and only the epic's approved picture asks for them, so the epic checks them.",
        );
      } finally {
        await app.close();
      }
    });

    it('fails for a run that is no part when a checked page is missing, though its own approved look names the page', async () => {
      const ownLook = { page: 'run', picture: '/work/brief/attachments/look.png' };
      const { app, runs, check, capture, tree } = await screensRun(
        'PROJ-252',
        'src/overview/page.ts',
        ['overview', 'run'],
        [ownLook],
      );
      try {
        screensWithout(tree, 'run');
        check.mockResolvedValue({ passed: 1, total: 1, flaky: [], trees: await capturedAs(tree) });
        await app.get(PipelineService).step('checks', 'PROJ-252');
        expect(capture).not.toHaveBeenCalled();
        expect((await runs.findRun('PROJ-252'))?.currentStep).toBe('implement');
        const issues = JSON.parse((await app.get(DocumentRepository).latestBody('PROJ-252', 'issues')) ?? '[]');
        expect(issues[0].body).toContain('the checked pages run are not named in screens.pages');
      } finally {
        await app.close();
      }
    });

    it("fails for a part whose own research names the page its epic's approved picture names, as the page is not left out", async () => {
      const { app, runs, check, capture, tree } = await screensRun('PROJ-253', 'src/overview/page.ts', [
        'overview',
        'run',
      ]);
      try {
        await partOf(app, 'PROJ-253', [epicLook]);
        screensWithout(tree, 'run');
        check.mockResolvedValue({ passed: 1, total: 1, flaky: [], trees: await capturedAs(tree) });
        await app.get(PipelineService).step('checks', 'PROJ-253');
        expect(capture).not.toHaveBeenCalled();
        expect((await runs.findRun('PROJ-253'))?.currentStep).toBe('implement');
        const issues = JSON.parse((await app.get(DocumentRepository).latestBody('PROJ-253', 'issues')) ?? '[]');
        expect(issues[0].body).toContain('the checked pages run are not named in screens.pages');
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

    it('returns to implement with a services failure of the capture as services, not as pages that did not render', async () => {
      const { app, runs, fake } = await screensRun('PROJ-214', 'src/overview/page.ts');
      try {
        fake.failWithServices = 'service web did not start:\nboom';
        await app.get(PipelineService).step('checks', 'PROJ-214');
        const run = (await runs.findRun('PROJ-214'))!;
        expect([run.currentStep, run.attemptsChecks]).toEqual(['implement', 1]);
        const issues = JSON.parse((await app.get(DocumentRepository).latestBody('PROJ-214', 'issues')) ?? '[]');
        expect(issues[0].body).toBe(
          "billing-api: the project's services did not build or start, so the checks that need them did not run.\nservice web did not start:\nboom",
        );
        expect(issues[0].body).not.toContain('did not render');
        expect(issues[0].failed).toEqual([
          { repo: 'billing-api', command: 'screens', tail: 'service web did not start:\nboom', services: true },
        ]);
        // The loop counts the return, and names no command as its cause: the services stopped it.
        const [loop] = await app.get(EventRepository).listLoops(run.id);
        expect(readLoopDetail(loop.detail)).toEqual({ commands: [], services: true });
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
        expect(await check.mock.calls[0]?.[0].stateLooksAt?.({})).toBe(true);
      } finally {
        await app.close();
      }
    });

    it('does not ask the checks to keep state files for a design task, whose only file is the design rules', async () => {
      const look = {
        page: 'overview',
        picture: '/work/brief/attachments/look.png',
        state: 'menu-open',
        width: 20,
        height: 10,
      };
      const { app, runs, check, tree } = await screensRun('PROJ-221', 'src/overview/page.ts', ['overview'], [look]);
      try {
        writeFileSync(join(tree, '.swarmloop.json'), JSON.stringify({ ...manifest, design: { rules: 'DESIGN.md' } }));
        const run = (await runs.findRun('PROJ-221'))!;
        run.files = '["DESIGN.md"]';
        await storeRun(runs, run);
        await app.get(PipelineService).step('checks', 'PROJ-221');
        expect(await check.mock.calls[0]?.[0].stateLooksAt?.({})).toBe(false);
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

    describe('a return after a return of the same run', () => {
      const stateLook = {
        page: 'overview',
        picture: '/work/brief/attachments/look.png',
        state: 'menu-open',
        width: 20,
        height: 10,
      };

      /**
       * A first checks visit that returns a red command, a change of the files, then a second checks visit that returns
       * for `looks` or for the render. Then implement answers it with the files unchanged.
       */
      async function returnedAgain(key: string, looks: Look[], render?: string) {
        const made = await screensRun(key, 'src/overview/page.ts', ['overview'], looks);
        const { app, check, tree, agent, fake, runs } = made;
        const documents = app.get(DocumentRepository);
        const lint = { repo: 'billing-api', command: 'npm run lint', tail: '$ npm run lint\nerror: no-unused-vars' };
        check.mockRejectedValueOnce(new RequiredCheckFailed(failure, [lint]));
        jest.spyOn(app.get(EnvironmentService), 'prepare').mockResolvedValue({
          launch: { image: 'test-image', cliVolume: 'test-cli', path: '/usr/bin', certFile: false, caches: [] },
          record: { repo: 'billing-api', config: { source: '.swarmloop.json', cache: [], checks: [] } },
        });
        await app.get(PipelineService).step('checks', key);
        const first = await documents.latestBody(key, 'return');
        writeFileSync(join(tree, 'src/overview/next.ts'), 'export const next = 1;\n');
        if (render) fake.failWith = render;
        await app.get(PipelineService).step('checks', key);
        const run = (await runs.findRun(key))!;
        const notes = await latestReturnedNotes(documents, run.id);
        const stored = await documents.latestBody(key, 'checks_tree');
        await app.get(PipelineService).step('implement', key);
        const prompts = agent.mock.calls.map((call) => (call[0] as { prompt: string }).prompt);
        return { app, first, notes, stored, tree, prompts };
      }

      it('gives implement the notes of the looks that failed, not of the red command before, and refuses an answer that changed no file', async () => {
        const { app, first, notes, stored, tree, prompts } = await returnedAgain('PROJ-230', [stateLook]);
        try {
          expect(first).toContain('npm run lint');
          expect(notes).toContain('looks/overview/menu-open-20x10-light.png');
          expect(notes).not.toContain('npm run lint');
          expect(stored).toBe(await changeFingerprint(tree));
          expect(prompts[1]).toContain('implementation: the files are unchanged since the checks return');
        } finally {
          await app.close();
        }
      });

      it('gives implement the render log, not the red command before, and refuses an answer that changed no file', async () => {
        const render = 'font "Plex Sans" did not load';
        const { app, first, notes, stored, tree, prompts } = await returnedAgain('PROJ-231', [], render);
        try {
          expect(first).toContain('npm run lint');
          expect(notes).toContain(render);
          expect(notes).not.toContain('npm run lint');
          expect(stored).toBe(await changeFingerprint(tree));
          expect(prompts[1]).toContain('implementation: the files are unchanged since the checks return');
        } finally {
          await app.close();
        }
      });
    });
  });
});
