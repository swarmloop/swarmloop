import { mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import type { PlanChatLog } from '../../../contract/backlog/plan-chat';
import { imagesDir } from '../../../history/files/run-paths';
import type { ChainAsked, ChainQuestion } from '../../shared/subtasks/subtask-ops';
import type { PlanLaunch, PlanReads } from '../visit-state';
import { FakeScreenCapture } from '../../../testing/fakes/fake-screen-capture';
import type { ModelStepContext } from '../../agent-step';
import { approvedLooks, type ApprovedLook } from '../../shared/screens/approved-looks';
import type { PlanVisit } from '../visit-state';
import { DRAWINGS_ENVIRONMENT, PART_RUN, looksDepsIn } from './drawings.spec-helpers';
import { waitingForAnswers } from '../waiting';
import { drawingOf, drawingRender, pictureApproval } from './visit-pictures';

const PICTURE = '/work/brief/attachments/look.png';
const CTX = { opened: { run: PART_RUN } } as unknown as ModelStepContext;
const MOUNTS = [{ hostPath: '/data/worktrees/EPIC-1-a/demo', containerPath: '/work/demo' }];

/** A visit that names the pages the brief checks, with the screens of DRAWINGS_ENVIRONMENT and no approved looks. */
function visitOf(
  patch: Partial<Pick<PlanVisit, 'environment' | 'mounts' | 'checkPages'>> & { looks?: ApprovedLook[] } = {},
) {
  return {
    environment: DRAWINGS_ENVIRONMENT,
    mounts: MOUNTS,
    round: '3',
    checkPages: ['overview'],
    looks: [],
    ...patch,
  };
}

describe('drawingRender', () => {
  it('builds the render of the visit from its run, round, environment and first worktree', () => {
    const capture = new FakeScreenCapture(null as never);
    const render = drawingRender({ capture, config: null as never }, CTX, visitOf());
    expect(render).toMatchObject({
      key: 'EPIC-1-a',
      round: '3',
      environment: DRAWINGS_ENVIRONMENT,
      tree: '/data/worktrees/EPIC-1-a/demo',
    });
  });

  it('is none for a project without screens and for a visit with no worktree', () => {
    const deps = { capture: null as never, config: null as never };
    expect(drawingRender(deps, CTX, visitOf({ environment: undefined }))).toBeNull();
    expect(drawingRender(deps, CTX, visitOf({ mounts: [] }))).toBeNull();
  });
});

describe('drawingOf', () => {
  it('draws the checked pages minus the ones an epic above has a picture of, and captures their baseline', async () => {
    const looks = looksDepsIn({ 'EPIC-1': ['look.png'] }, { 'EPIC-1': [{ page: 'overview', picture: PICTURE }] });
    const capture = new FakeScreenCapture(looks.config);
    const pictured = await approvedLooks(PART_RUN, looks);
    const drawing = await drawingOf(
      { capture, config: looks.config },
      CTX,
      visitOf({ checkPages: ['overview', 'settings'], looks: pictured }),
    );
    expect(drawing.pages).toEqual(['settings']);
    expect(capture.pageCalls).toEqual([expect.objectContaining({ step: 'plan', pages: ['settings'] })]);
    expect(drawing.baseline.paths).toEqual(
      expect.arrayContaining(['/work/brief/images/plan/baseline/settings-20x10-light.png']),
    );
  });

  it('hands the answers the brief names to the baseline capture', async () => {
    const looks = looksDepsIn({}, {});
    const capture = new FakeScreenCapture(looks.config);
    const named = [{ page: 'overview', method: 'GET', path: '/api/gone', status: 404 as const }];
    await drawingOf({ capture, config: looks.config }, CTX, { ...visitOf(), named });
    expect(capture.pageCalls).toEqual([expect.objectContaining({ step: 'plan', named })]);
  });

  it('captures no baseline when no page is drawn', async () => {
    const looks = looksDepsIn({ 'EPIC-1': ['look.png'] }, { 'EPIC-1': [{ page: 'overview', picture: PICTURE }] });
    const capture = new FakeScreenCapture(looks.config);
    const pictured = await approvedLooks(PART_RUN, looks);
    const drawing = await drawingOf({ capture, config: looks.config }, CTX, visitOf({ looks: pictured }));
    expect(drawing).toEqual({ pages: [], baseline: { paths: [], failure: null } });
    expect(capture.pageCalls).toEqual([]);
  });

  it('draws no page and captures nothing for a project without screens', async () => {
    const looks = looksDepsIn({}, {});
    const capture = new FakeScreenCapture(looks.config);
    const drawing = await drawingOf(
      { capture, config: looks.config },
      CTX,
      visitOf({ environment: undefined, checkPages: [] }),
    );
    expect(drawing).toEqual({ pages: [], baseline: { paths: [], failure: null } });
    expect(capture.pageCalls).toEqual([]);
  });
});

describe('pictureApproval', () => {
  const HOME = { page: 'home', html: '<p>home</p>' };
  const SETTINGS = { page: 'settings', html: '<p>settings</p>' };
  const render = '/files/EPIC-1-a/images/plan/1/drawing-home-1440x900-light.png';
  const settingsRender = '/files/EPIC-1-a/images/plan/1/drawing-settings-1440x900-light.png';
  const redrawnPath = '/files/EPIC-1-a/images/plan/2/drawing-home-1440x900-light.png';
  const redrawnRender = {
    step: 'plan',
    round: '2',
    kind: 'drawing',
    screen: 'home',
    width: 1440,
    height: 900,
    scheme: 'light',
    path: redrawnPath,
  } as const;

  /** A visit whose stored plan holds the drawing of `home`, drawn in round 1, and whose chat is `log`. */
  function asking(
    options: {
      approval?: 'person' | 'planner' | 'agent';
      log?: PlanChatLog;
      drawn?: boolean;
      askPictures?: string;
      redrawn?: boolean;
    } = {},
  ) {
    const looks = looksDepsIn({}, {});
    const folder = join(imagesDir(looks.config, PART_RUN.key), 'plan', '1');
    mkdirSync(folder, { recursive: true });
    if (options.drawn !== false) writeFileSync(join(folder, 'drawing-home-1440x900-light.png'), 'png');
    if (options.redrawn) {
      writeFileSync(join(folder, 'drawing-settings-1440x900-light.png'), 'png');
      const again = join(imagesDir(looks.config, PART_RUN.key), 'plan', '2');
      mkdirSync(again, { recursive: true });
      writeFileSync(join(again, 'drawing-home-1440x900-light.png'), 'png');
    }
    const questions: ChainQuestion[] = [];
    const subtasks = {
      askUp: async (_run: unknown, question: ChainQuestion): Promise<ChainAsked> => {
        questions.push(question);
        return { asked: 'starter', level: 1, answer: options.approval === 'planner' ? 'OK' : null };
      },
    };
    const stored = options.redrawn ? [HOME, SETTINGS] : [HOME];
    const read = jest.fn(async () => ({ stored, epicPages: [] as string[] }));
    const visit = {
      environment: {
        ...DRAWINGS_ENVIRONMENT,
        design: { ...DRAWINGS_ENVIRONMENT.design!, approval: options.approval ?? 'person' },
      },
      pages: { stored: ['home', 'settings'], known: ['home', 'settings'], offered: false, looks: [] },
      drawingRecord: read,
    } as unknown as PlanVisit;
    const launch = {
      result: { drawings: [], ...(options.askPictures ? { askPictures: options.askPictures } : {}) },
      drawn: () => (options.redrawn ? [{ drawing: HOME, images: [redrawnRender] }] : []),
    } as unknown as PlanLaunch;
    const reads = { questions: '', chat: async () => options.log ?? { entries: [], revisions: [] } } as PlanReads;
    const ctx = { opened: { run: { ...PART_RUN, key: PART_RUN.key }, startedAt: 'at' }, write: jest.fn() };
    const ask = () =>
      pictureApproval({ subtasks: subtasks as never, config: looks.config }, ctx as never, visit, launch, reads);
    return { ask, questions, read };
  }

  it('asks a stored drawing no ask has shown, and leaves the plan waiting for the OK', async () => {
    const { ask, questions } = asking();

    const result = await ask();

    expect(result?.route).toEqual({ to: 'wait', reason: 'questions are open' });
    expect(result?.outputs.map((output) => output.artifact.kind)).toEqual(['plan_result']);
    expect(questions).toHaveLength(1);
    expect(questions[0].attachments?.map((file) => file.path)).toEqual([render]);
  });

  it('jumps back to the plan when the planner answers the ask at once', async () => {
    const { ask } = asking({ approval: 'planner' });
    expect((await ask())?.route).toEqual({ to: 'jump', step: 'plan' });
  });

  it('asks nothing for a drawing an earlier ask showed, so the plan can be done', async () => {
    const log: PlanChatLog = {
      entries: [
        {
          key: 'up-1',
          role: 'planner',
          kind: 'question',
          from: 'plan',
          text: 'Approve?',
          at: 'at',
          state: 'taken',
          attachments: [{ id: 'a', name: 'a', size: 1, path: render }],
        },
      ],
      revisions: [],
    };
    const { ask, questions } = asking({ log });
    expect(await ask()).toBeNull();
    expect(questions).toEqual([]);
  });

  it('asks again with the drawings of the last ask and the explanation, naming the visit', async () => {
    const shown: PlanChatLog = {
      entries: [
        {
          key: 'up-1',
          role: 'planner',
          kind: 'question',
          from: 'plan',
          text: 'Approve?',
          at: 'at',
          state: 'taken',
          attachments: [{ id: 'a', name: 'a', size: 1, path: render }],
        },
      ],
      revisions: [],
    };
    const { ask, questions } = asking({ log: shown, askPictures: 'Here they are again.' });

    const result = await ask();

    expect(result?.route).toEqual({ to: 'wait', reason: 'questions are open' });
    expect(questions).toHaveLength(1);
    expect(questions[0].attachments?.map((file) => file.path)).toEqual([render]);
    expect(questions[0].text).toMatch(/\n\nHere they are again\.$/);
    expect(questions[0]).toMatchObject({ approval: 'person', ask: 'at' });
  });

  it('asks again with only the drawings this visit redrew, not the rest of the last ask', async () => {
    const shown: PlanChatLog = {
      entries: [
        {
          key: 'up-1',
          role: 'planner',
          kind: 'question',
          from: 'plan',
          text: 'Approve?',
          at: 'at',
          state: 'taken',
          attachments: [
            { id: 'a', name: 'a', size: 1, path: render },
            { id: 'b', name: 'b', size: 1, path: settingsRender },
          ],
        },
      ],
      revisions: [],
    };
    const { ask, questions } = asking({ log: shown, askPictures: 'I made it wider.', redrawn: true });

    await ask();

    expect(questions).toHaveLength(1);
    expect(questions[0].attachments?.map((file) => file.path)).toEqual([redrawnPath]);
    expect(questions[0].ask).toBe('at');
  });

  it('carries no picture and no ask in a question of the plan that is not about pictures', () => {
    const waiting = waitingForAnswers(
      { opened: { startedAt: 'at' } } as never,
      { subtask: false } as PlanVisit,
      { questions: ['Which page size?'] } as never,
    );
    expect(waiting?.route).toEqual({ to: 'wait', reason: 'questions are open' });
    expect(JSON.stringify(waiting?.outputs)).not.toContain('attachments');
    expect(JSON.stringify(waiting?.outputs)).not.toContain('"ask"');
  });

  it('asks nothing for a drawing with no render', async () => {
    const { ask, questions } = asking({ drawn: false });
    expect(await ask()).toBeNull();
    expect(questions).toEqual([]);
  });

  it('asks nothing and reads nothing when the agent approves', async () => {
    const { ask, questions, read } = asking({ approval: 'agent' });
    expect(await ask()).toBeNull();
    expect(questions).toEqual([]);
    expect(read).not.toHaveBeenCalled();
  });
});
