import 'reflect-metadata';
import { existsSync, mkdirSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import { AppConfig } from '../config/env/env';
import { ERROR_CODES } from '../contract/reasons/error-codes';
import { SwarmloopError } from '../core/errors/swarmloop-error';
import { DocumentRepository } from '../history/documents/document.repository';
import { attachmentsDir, imagesDir } from '../history/files/run-paths';
import { RunRepository } from '../history/runs/run.repository';
import { SCREEN_CAPTURE, type ScreenCapture } from '../steps/shared/screens/screen-capture';
import { CommandService } from '../pipeline/commands/command.service';
import type { CheckAnswer } from '../agent-result/definitions/plan/research';
import { checkDocker } from './check-docker.spec-helpers';
import { FakeScreenCapture } from './fakes/fake-screen-capture';
import { createFlowHarness } from './flow-harness';
import { assertInvariants } from './flow-invariants';
import { BlockAgentRunner, DEFAULT_RESEARCH, PLAN_CHANGE } from './result-answer';
import { remember } from './runs.spec-helpers';

const KEY = 'PROJ-480';
const PAGE = 'src/overview/page.ts';
const QUESTION = 'May the page run come off the checked pages?';
const SCREENS = {
  serve: 'npm start',
  url: 'http://localhost:3000',
  pages: [
    { name: 'overview', path: '/', sizes: [{ width: 20, height: 10 }] },
    { name: 'run', path: '/runs/a', sizes: [{ width: 20, height: 10 }] },
  ],
};
const swarmloopJson = (screens: object | undefined) =>
  JSON.stringify({ version: 1, image: 'node:22-bookworm', checks: ['npm test'], screens });
const manifest = (screens: object | undefined) => ({
  '.swarmloop.json': swarmloopJson(screens),
  'DESIGN.md': '# Design rules\n\nOne meaning per color.\n',
});
/** What a reviewer was given: its instructions, then its message. */
const reviewerPrompt = (blocks: BlockAgentRunner, name: string) => {
  const launch = blocks.prompts.find((found) => found.step === `code-review-${name}`);
  return `${launch?.instructions ?? ''}\n\n${launch?.prompt ?? ''}`;
};

describe('a change to a named screen is captured for the implementer and in the checks, and the requirements reviewer looks', () => {
  let flow: Awaited<ReturnType<typeof createFlowHarness>>;
  let blocks: BlockAgentRunner;
  let capture: jest.SpyInstance;
  let fake: FakeScreenCapture;
  let changed = PAGE;

  beforeEach(() => {
    changed = PAGE;
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const config = () => flow.app.app.get(AppConfig);

  /**
   * The app is up on a repository with the files; the implement agent writes `changed` into the worktree on every pass. The research
   * agent answers `research` on top of its default: `checkPages` names the pages the brief asks to check, `checkAnswers` the
   * answers it names as right. With `without`, the first implement pass also takes that page out of `screens.pages`, uncommitted.
   */
  async function boot(
    files: Record<string, string>,
    scripts: ConstructorParameters<typeof BlockAgentRunner>[0] = {},
    research: { checkPages?: string[]; checkAnswers?: CheckAnswer[] } = { checkPages: ['overview'] },
    without?: string,
  ) {
    blocks = new BlockAgentRunner(scripts, { research: { ...DEFAULT_RESEARCH, ...research } });
    flow = await createFlowHarness(KEY, {
      blocks,
      realImplement: 'all',
      realReview: true,
      realSteps: ['checks'],
      repoFiles: files,
      sandboxCalls: checkDocker(() => 0).calls,
    });
    fake = new FakeScreenCapture(config());
    capture = jest
      .spyOn(flow.app.app.get<ScreenCapture>(SCREEN_CAPTURE), 'capturePages')
      .mockImplementation((input) => fake.capturePages(input));
    const delegate = blocks.run.bind(blocks);
    let passes = 0;
    jest.spyOn(blocks, 'run').mockImplementation((input) => {
      if (input.step === 'implement') {
        passes += 1;
        mkdirSync(dirname(join(flow.tree, changed)), { recursive: true });
        writeFileSync(join(flow.tree, changed), `export const page = ${passes};\n`);
        if (passes === 1 && without) {
          const pages = SCREENS.pages.filter((page) => page.name !== without);
          writeFileSync(join(flow.tree, '.swarmloop.json'), swarmloopJson({ ...SCREENS, pages }));
        }
      }
      return delegate(input);
    });
  }

  /** The run waits at research: its brief is read, its pages are recorded, and the flow goes on to implement. */
  async function start(): Promise<void> {
    const documents = flow.app.app.get(DocumentRepository);
    await remember(flow.app.app.get(RunRepository), documents, KEY, 'research', 'waiting');
    await flow.person('resume');
  }

  const stepOf = async () => (await flow.app.app.get(RunRepository).findRun(KEY))?.currentStep;

  it('renders for the implementer when it asks, captures in the checks, keeps the images and shows them to the requirements reviewer only', async () => {
    const checkAnswers = [{ page: 'overview', method: 'GET', path: '/api/gone', status: 403 }];
    await boot(
      manifest(SCREENS),
      {
        implement: [{ block: { implementation: ['changed the page'], summary: ['did it'], render: ['overview'] } }],
      },
      { checkPages: ['overview'], checkAnswers },
    );
    const references = imagesDir(config(), KEY);
    mkdirSync(attachmentsDir(config(), KEY), { recursive: true });
    writeFileSync(join(attachmentsDir(config(), KEY), 'sketch.png'), 'x');
    await start();

    expect(capture.mock.calls.map(([input]) => [input.step, input.round, input.pages])).toEqual([
      ['plan', 'baseline', ['overview']],
      ['implement', '1', ['overview']],
      ['checks', '1', ['overview']],
    ]);
    expect(capture.mock.calls.find(([input]) => input.step === 'implement')?.[0].named).toEqual(checkAnswers);
    const implement = blocks.prompts.filter((launch) => launch.step === 'implement');
    expect(implement[1]?.prompt).toContain('/work/brief/images/implement/1/overview-20x10-light.png');
    expect(existsSync(join(references, 'checks', '1', 'overview-20x10-light.png'))).toBe(true);
    const requirements = reviewerPrompt(blocks, 'requirements');
    expect(requirements).toContain('/work/brief/images/checks/1/overview-20x10-light.png');
    expect(requirements).toContain('/work/brief/attachments/sketch.png');
    expect(requirements).toContain('The design rules of the project are in DESIGN.md.');
    expect(requirements).toContain('what the reference shows and the screen lacks');
    for (const other of ['code', 'behavior']) {
      expect(reviewerPrompt(blocks, other)).not.toContain('/work/brief/images/checks');
      expect(reviewerPrompt(blocks, other)).toContain('Design rules (DESIGN.md)');
    }
    expect(await stepOf()).toBe('done');
    await assertInvariants(flow.app);
  });

  it('captures each page in both schemes and judges a dark approved picture against the dark screenshot only', async () => {
    const picture = '/work/brief/attachments/dark.png';
    await boot(manifest({ ...SCREENS, schemes: ['light', 'dark'] }), {
      plan: [
        {
          block: {
            summary: ['planned the change'],
            plan: ['do the change - files: a.ts - proof: a.spec.ts'],
            covers: [['R1']],
            change: PLAN_CHANGE,
            approvedLooks: [{ page: 'overview', picture, scheme: 'dark' }],
          },
        },
      ],
    });
    mkdirSync(attachmentsDir(config(), KEY), { recursive: true });
    writeFileSync(join(attachmentsDir(config(), KEY), 'dark.png'), 'x');
    await start();

    const shots = join(imagesDir(config(), KEY), 'checks', '1');
    expect(existsSync(join(shots, 'overview-20x10-light.png'))).toBe(true);
    expect(existsSync(join(shots, 'overview-20x10-dark.png'))).toBe(true);
    const requirements = reviewerPrompt(blocks, 'requirements');
    expect(requirements).toContain(
      `- overview, 20x10, dark: /work/brief/images/checks/1/overview-20x10-dark.png against the approved picture ${picture}`,
    );
    expect(requirements).not.toContain('overview-20x10-light.png against');
    expect(await stepOf()).toBe('done');
  });

  it('captures only the page the brief names, renders it for the implementer and shows it to the requirements reviewer', async () => {
    changed = 'src/billing/invoice.ts';
    await boot(
      manifest(SCREENS),
      {
        implement: [{ block: { implementation: ['changed it'], summary: ['did it'], render: ['run', 'overview'] } }],
      },
      { checkPages: ['run'] },
    );
    await start();

    expect(JSON.parse((await flow.app.app.get(DocumentRepository).latestBody(KEY, 'check_pages')) ?? 'null')).toEqual([
      'run',
    ]);
    expect(blocks.prompts.find((launch) => launch.step === 'plan')?.prompt).toContain(
      'This run checks these pages: run.',
    );
    // The plan captures the page as it is now, the baseline its drawings start from.
    expect(capture.mock.calls.map(([input]) => [input.step, input.pages])).toEqual([
      ['plan', ['run']],
      ['implement', ['run']],
      ['checks', ['run']],
    ]);
    const implement = blocks.prompts.filter((launch) => launch.step === 'implement');
    expect(implement[1]?.prompt).toContain('There is no page named overview in this run.');
    expect(reviewerPrompt(blocks, 'requirements')).toContain('/work/brief/images/checks/1/run-20x10-light.png');
    expect(await stepOf()).toBe('done');
  });

  it("captures nothing when the brief names no page, although the change touches a page's files", async () => {
    await boot(manifest(SCREENS), {}, { checkPages: [] });
    await start();

    expect(JSON.parse((await flow.app.app.get(DocumentRepository).latestBody(KEY, 'check_pages')) ?? 'null')).toEqual(
      [],
    );
    expect(blocks.prompts.find((launch) => launch.step === 'plan')?.prompt).toContain(
      'This run checks no page: nothing is captured.',
    );
    expect(capture).not.toHaveBeenCalled();
    expect(blocks.prompts.filter((launch) => launch.step === 'implement')[0]?.prompt).not.toContain('Design rules');
    expect(reviewerPrompt(blocks, 'requirements')).not.toContain('/work/brief/images');
    expect(reviewerPrompt(blocks, 'requirements')).not.toContain('Design rules');
    expect(await stepOf()).toBe('done');
  });

  it('makes no capture call for a project without screens', async () => {
    await boot(manifest(undefined), {}, {});
    await start();

    expect(capture).not.toHaveBeenCalled();
    expect(reviewerPrompt(blocks, 'requirements')).not.toContain('/work/brief/images');
    expect(reviewerPrompt(blocks, 'requirements')).not.toContain('what the reference shows and the screen lacks');
    expect(await stepOf()).toBe('done');
  });

  it('fails the checks with the capture log, which the implementer reads, and passes after the fix', async () => {
    await boot(manifest(SCREENS));
    // The plan's baseline capture goes through; the first capture of the checks fails, and the fix passes it.
    capture.mockImplementationOnce((input) => fake.capturePages(input));
    capture.mockResolvedValueOnce({ ok: false, images: [], log: 'font "Plex Sans" did not load' });
    await start();

    expect(capture.mock.calls.map(([input]) => input.step)).toEqual(['plan', 'checks', 'checks']);
    expect(capture.mock.calls.map(([input]) => input.round)).toEqual(['baseline', '1', '2']);
    const implement = blocks.prompts.filter((launch) => launch.step === 'implement');
    expect(implement[1]?.prompt).toContain('font "Plex Sans" did not load');
    expect(await stepOf()).toBe('done');
  });

  it('leaves the run waiting with its next try when the renderer cannot be reached', async () => {
    await boot(manifest(SCREENS));
    // The plan's baseline capture goes through; the checks' capture finds the renderer down.
    capture.mockImplementationOnce((input) => fake.capturePages(input));
    capture.mockRejectedValue(new SwarmloopError('the renderer is down', { code: ERROR_CODES.DOCKER_UNAVAILABLE }));
    await start();

    const run = (await flow.app.app.get(RunRepository).findRun(KEY))!;
    expect([run.status, run.currentStep]).toEqual(['waiting', 'checks']);
    const reason = JSON.parse(run.stateReason ?? '{}') as { code: string; message: string };
    expect(reason.code).toBe('DOCKER_UNAVAILABLE');
    expect(reason.message).toContain('next try at');
  });

  it('takes a page off when implement asks its planner, and the next checks do not open it, also after a replay from plan', async () => {
    const takeOff = {
      reply: 'The brief no longer checks the run page.',
      pageChanges: [{ page: 'run', action: 'remove', reason: 'the brief no longer checks it' }],
    };
    await boot(
      manifest(SCREENS),
      {
        implement: [
          { block: { implementation: ['changed the page'], summary: ['did it'] } },
          { block: { implementation: [], summary: ['stopped at a choice'], question: QUESTION } },
        ],
        plan: [
          {
            block: {
              summary: ['planned the change'],
              plan: ['do the change - files: a.ts - proof: a.spec.ts'],
              covers: [['R1']],
              change: PLAN_CHANGE,
            },
          },
          { block: takeOff },
        ],
      },
      { checkPages: ['overview', 'run'] },
      'run',
    );
    await start();

    const checked = async () =>
      JSON.parse((await flow.app.app.get(DocumentRepository).latestBody(KEY, 'check_pages')) ?? 'null');
    const implement = blocks.prompts.filter((launch) => launch.step === 'implement');
    expect(implement[1]?.prompt).toContain('Put them back in screens.pages, or have the plan take them off');
    expect(blocks.prompts.find((launch) => launch.step === 'plan' && launch.prompt.includes(QUESTION))).toBeDefined();
    expect(await checked()).toEqual(['overview']);
    expect(capture.mock.calls.filter(([input]) => input.step === 'checks').map(([input]) => input.pages)).toEqual([
      ['overview'],
    ]);
    expect(await stepOf()).toBe('done');

    const plans = () => blocks.prompts.filter((launch) => launch.step === 'plan').length;
    const before = plans();
    await flow.app.app.get(CommandService).submit('replay', KEY, { step: 'plan', prompt: 'Keep the plan as it is.' });
    await flow.app.settled();
    expect(plans()).toBeGreaterThan(before);
    expect(await checked()).toEqual(['overview']);
  });
});
