import { mkdirSync, writeFileSync } from 'fs';
import { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { AppConfig } from '../../../config/env/env';
import { testEnv } from '../../../config/env/env.spec-helpers';
import type { DocumentRepository } from '../../../history/documents/document.repository';
import type { RunEntity } from '../../../history/entities';
import { attachmentsDir, imagesDir } from '../../../history/files/run-paths';
import type { RunRepository } from '../../../history/runs/run.repository';
import { git, repoTemplate } from '../../../testing/git-fixture';
import { ARTIFACTS } from '../../contract/artifacts';
import { planFields, withPlan } from '../../plan/record';
import { judgedLooks } from './look-judgement';

const MOCKUP = 'design/mockups/overview.html';
const MANIFEST = JSON.stringify({
  version: 1,
  image: 'node:22',
  screens: {
    serve: 'npm start',
    url: 'http://localhost:3000',
    pages: [
      {
        name: 'overview',
        path: '/',
        sizes: [
          { width: 1440, height: 900 },
          { width: 390, height: 844 },
        ],
      },
      { name: 'run', path: '/runs/a', sizes: [{ width: 20, height: 10 }] },
    ],
  },
});

const copy = repoTemplate(({ clone }) => {
  git(clone, ['config', 'user.email', 'dev@example.com']);
  git(clone, ['config', 'user.name', 'Dev']);
  mkdirSync(join(clone, 'design', 'mockups'), { recursive: true });
  writeFileSync(join(clone, '.swarmloop.json'), MANIFEST);
  writeFileSync(join(clone, MOCKUP), '<h1>Approved</h1>');
  writeFileSync(join(clone, 'design', 'mockups', 'run.html'), '<h1>Run</h1>');
  git(clone, ['add', '.']);
  git(clone, ['commit', '-m', 'init']);
});

const run = (key: string, extra: Partial<RunEntity> = {}): RunEntity =>
  ({ id: 1, key, prompt: '', parentRunId: null, taskId: null, ...extra }) as RunEntity;

/** The documents of the runs by key: kind to body. */
function documentsOf(stored: Record<string, Record<string, string>>): DocumentRepository {
  return {
    latestBody: async (key: string, kind: string) => stored[key]?.[kind] ?? null,
    latestDocument: async (key: string, kind: string) => {
      const body = stored[key]?.[kind];
      return body === undefined ? null : { id: 1, kind, body };
    },
  } as unknown as DocumentRepository;
}

const planOf = (...files: string[]): Record<string, string> => ({
  requirements: withPlan('{"prompt":"p"}\n', {
    ...planFields([`Build the page - files: ${files.join(', ')} - proof: a.spec.ts`]),
    decision: 'approve',
  }),
});

async function setup(key = 'PROJ-1') {
  const root = await mkdtemp(join(tmpdir(), 'swarmloop-look-'));
  const config = new AppConfig(testEnv({ SWARMLOOP_ROOT: root }));
  const { clone } = copy(root, 'web');
  git(clone, ['switch', '-c', 'feature']);
  const mounts = [{ hostPath: clone, containerPath: '/work/web' }];
  const render = (round: string, file: string): string => {
    const folder = join(imagesDir(config, key), 'plan', round);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, file), 'png');
    return `/work/brief/images/plan/${round}/${file}`;
  };
  const redraw = (text = '<h1>New</h1>'): void => writeFileSync(join(clone, MOCKUP), text);
  return { config, mounts, render, redraw, clone };
}

const noRuns = { findById: async () => null, childRuns: async () => [] } as unknown as Pick<
  RunRepository,
  'findById' | 'childRuns'
>;

describe('judgedLooks', () => {
  it('judges a checked page whose changed mockup a plan item lists, with the newest render of each size', async () => {
    const { config, mounts, render, redraw } = await setup();
    redraw();
    render('1', 'mockup-overview-1440x900-light.png');
    const newest = render('2', 'mockup-overview-1440x900-light.png');
    const small = render('1', 'reference-overview-390x844-light.png');
    const documents = documentsOf({ 'PROJ-1': planOf(MOCKUP, 'dashboard/app/page.tsx') });
    expect(await judgedLooks({ config, runs: noRuns, documents }, run('PROJ-1'), mounts, ['overview'])).toEqual([
      {
        page: 'overview',
        renders: [
          { width: 1440, height: 900, scheme: 'light', path: newest },
          { width: 390, height: 844, scheme: 'light', path: small },
        ],
      },
    ]);
  });

  it('judges a page of a project with both schemes against the newest render of each size in each scheme', async () => {
    const { config, mounts, render, redraw, clone } = await setup();
    const both = JSON.parse(MANIFEST) as { screens: object };
    writeFileSync(
      join(clone, '.swarmloop.json'),
      JSON.stringify({ ...both, screens: { ...both.screens, schemes: ['light', 'dark'] } }),
    );
    git(clone, ['commit', '-q', '-am', 'draw both schemes']);
    redraw();
    render('1', 'mockup-overview-1440x900-dark.png');
    const light = render('2', 'mockup-overview-1440x900-light.png');
    const dark = render('2', 'mockup-overview-1440x900-dark.png');
    const documents = documentsOf({ 'PROJ-1': planOf(MOCKUP) });
    const looks = await judgedLooks({ config, runs: noRuns, documents }, run('PROJ-1'), mounts, ['overview']);
    expect(looks[0]?.renders).toEqual([
      { width: 1440, height: 900, scheme: 'light', path: light },
      { width: 1440, height: 900, scheme: 'dark', path: dark },
    ]);
  });

  it('judges the page whose own mockup changed, not the others', async () => {
    const { config, mounts, clone } = await setup();
    writeFileSync(join(clone, 'design', 'mockups', 'run.html'), '<h1>Run, wider</h1>');
    const documents = documentsOf({ 'PROJ-1': planOf('design/mockups/run.html') });
    const looks = await judgedLooks({ config, runs: noRuns, documents }, run('PROJ-1'), mounts, ['run']);
    expect(looks.map((look) => look.page)).toEqual(['run']);
  });

  it('judges a part whose task lists the mockup, against the base its root run names', async () => {
    const { config, mounts, redraw } = await setup('PROJ-1-a');
    redraw();
    const parent = run('PROJ-1', { id: 7, prompt: 'branch: main' });
    const part = run('PROJ-1-a', { id: 8, parentRunId: 7, taskId: 'a' });
    const runs = { findById: async (id: number) => (id === 7 ? parent : null), childRuns: async () => [] };
    const tasks = JSON.stringify([{ id: 'a', title: 'Page', description: '', files: [MOCKUP], proof: '' }]);
    const documents = documentsOf({ 'PROJ-1': { subtasks: tasks } });
    const looks = await judgedLooks({ config, runs: runs, documents }, part, mounts, ['overview']);
    expect(looks.map((look) => look.page)).toEqual(['overview']);
  });

  it('does not judge a mockup that equals the base', async () => {
    const { config, mounts } = await setup();
    const documents = documentsOf({ 'PROJ-1': planOf(MOCKUP) });
    expect(await judgedLooks({ config, runs: noRuns, documents }, run('PROJ-1'), mounts, ['overview'])).toEqual([]);
  });

  it('does not judge a changed mockup that nothing of the run lists', async () => {
    const { config, mounts, redraw } = await setup();
    redraw();
    const documents = documentsOf({ 'PROJ-1': planOf('dashboard/app/page.tsx') });
    expect(await judgedLooks({ config, runs: noRuns, documents }, run('PROJ-1'), mounts, ['overview'])).toEqual([]);
  });

  it('does not judge a page the brief did not ask to check', async () => {
    const { config, mounts, redraw } = await setup();
    redraw();
    const documents = documentsOf({ 'PROJ-1': planOf(MOCKUP) });
    expect(await judgedLooks({ config, runs: noRuns, documents }, run('PROJ-1'), mounts, ['run'])).toEqual([]);
    expect(await judgedLooks({ config, runs: noRuns, documents }, run('PROJ-1'), mounts, [])).toEqual([]);
  });

  it('does not judge when the named base does not exist', async () => {
    const { config, mounts, redraw } = await setup();
    redraw();
    const documents = documentsOf({ 'PROJ-1': planOf(MOCKUP) });
    const looks = await judgedLooks(
      { config, runs: noRuns, documents },
      run('PROJ-1', { prompt: 'branch: gone' }),
      mounts,
      ['overview'],
    );
    expect(looks).toEqual([]);
  });
});

describe('judgedLooks of a page with an approved picture', () => {
  const EPIC_ID = 7;
  const PICTURE = '/work/brief/attachments/overview.png';

  /** An epic run `PROJ-1` whose plan names the picture as the look of `overview`, with the picture in its attachments. */
  async function epicWithLook() {
    const made = await setup('PROJ-1-a');
    mkdirSync(attachmentsDir(made.config, 'PROJ-1'), { recursive: true });
    writeFileSync(join(attachmentsDir(made.config, 'PROJ-1'), 'overview.png'), 'png');
    const planResult = ARTIFACTS.planResult.format({
      summary: [],
      plan: ['Build it - files: design/mockups/run.html - proof: a.spec.ts'],
      questions: [],
      approvedLooks: [{ page: 'overview', picture: PICTURE }],
    } as never);
    const documents = documentsOf({ 'PROJ-1': { plan_result: planResult } });
    const epic = run('PROJ-1', { id: EPIC_ID, prompt: 'branch: main' });
    const runs = { findById: async (id: number) => (id === EPIC_ID ? epic : null), childRuns: async () => [] };
    return { ...made, documents, runs, epic };
  }

  it("pairs a part's checked page with its epic's picture at the epic's path and the page's first size", async () => {
    const { config, mounts, documents, runs } = await epicWithLook();
    const part = run('PROJ-1-a', { id: 8, parentRunId: EPIC_ID, taskId: 'a' });
    const path = '/work/brief/epics/PROJ-1/attachments/overview.png';
    expect(await judgedLooks({ config, runs, documents }, part, mounts, ['overview'])).toEqual([
      { page: 'overview', pictures: [path], renders: [{ width: 1440, height: 900, scheme: 'light', path }] },
    ]);
  });

  it('pairs a page with every approved picture given for it, the whole page and its pieces, each at the first size', async () => {
    const { config, mounts, runs, epic } = await epicWithLook();
    writeFileSync(join(attachmentsDir(config, 'PROJ-1'), 'overview-panel.png'), 'png');
    const panel = '/work/brief/attachments/overview-panel.png';
    const planResult = ARTIFACTS.planResult.format({
      summary: [],
      plan: ['Build it'],
      questions: [],
      approvedLooks: [
        { page: 'overview', picture: PICTURE },
        { page: 'overview', picture: panel },
      ],
    } as never);
    const documents = documentsOf({ 'PROJ-1': { plan_result: planResult } });
    expect(await judgedLooks({ config, runs, documents }, epic, mounts, ['overview'])).toEqual([
      {
        page: 'overview',
        pictures: [PICTURE, panel],
        renders: [
          { width: 1440, height: 900, scheme: 'light', path: PICTURE },
          { width: 1440, height: 900, scheme: 'light', path: panel },
        ],
      },
    ]);
  });

  it('pairs the epic with its own picture, whoever drew what', async () => {
    const { config, mounts, documents, runs, epic } = await epicWithLook();
    expect(await judgedLooks({ config, runs, documents }, epic, mounts, ['overview'])).toEqual([
      {
        page: 'overview',
        pictures: [PICTURE],
        renders: [{ width: 1440, height: 900, scheme: 'light', path: PICTURE }],
      },
    ]);
  });

  it('pairs a picture with the page in the scheme the picture shows', async () => {
    const { config, mounts, runs, epic } = await epicWithLook();
    const planResult = ARTIFACTS.planResult.format({
      summary: [],
      plan: ['Build it'],
      questions: [],
      approvedLooks: [{ page: 'overview', picture: PICTURE, scheme: 'dark' }],
    } as never);
    const documents = documentsOf({ 'PROJ-1': { plan_result: planResult } });
    const looks = await judgedLooks({ config, runs, documents }, epic, mounts, ['overview']);
    expect(looks[0]?.renders).toEqual([{ width: 1440, height: 900, scheme: 'dark', path: PICTURE }]);
  });

  it('judges a run outside the epic against nothing new, and a page the brief did not ask to check not at all', async () => {
    const { config, mounts, documents, runs, epic } = await epicWithLook();
    const outside = run('PROJ-2', { id: 9 });
    expect(await judgedLooks({ config, runs, documents }, outside, mounts, ['overview'])).toEqual([]);
    expect(await judgedLooks({ config, runs, documents }, epic, mounts, ['run'])).toEqual([]);
  });

  /** A picture file of the epic `PROJ-1`, written under its attachments; its path as the epic sees it. */
  function attach(config: AppConfig, name: string): string {
    mkdirSync(attachmentsDir(config, 'PROJ-1'), { recursive: true });
    writeFileSync(join(attachmentsDir(config, 'PROJ-1'), name), 'png');
    return `/work/brief/attachments/${name}`;
  }

  /** The documents of the epic `PROJ-1` whose plan names the given approved looks. */
  function looksOf(approvedLooks: object[]): DocumentRepository {
    const planResult = ARTIFACTS.planResult.format({
      summary: [],
      plan: ['Build it'],
      questions: [],
      approvedLooks,
    } as never);
    return documentsOf({ 'PROJ-1': { plan_result: planResult } });
  }

  it('pairs a picture that names no size at the first size, and a page-level render names no state', async () => {
    const { config, mounts, runs, epic } = await epicWithLook();
    const documents = looksOf([{ page: 'overview', picture: PICTURE }]);
    const looks = await judgedLooks({ config, runs, documents }, epic, mounts, ['overview']);
    expect(looks[0]?.renders).toEqual([{ width: 1440, height: 900, scheme: 'light', path: PICTURE }]);
    expect(looks[0]?.renders[0]).not.toHaveProperty('state');
  });

  it('pairs a drawn picture at its own width, height and scheme', async () => {
    const { config, mounts, runs, epic } = await epicWithLook();
    const drawn = attach(config, 'overview-drawn.png');
    const documents = looksOf([{ page: 'overview', picture: drawn, scheme: 'dark', width: 390, height: 844 }]);
    const looks = await judgedLooks({ config, runs, documents }, epic, mounts, ['overview']);
    expect(looks[0]?.renders).toEqual([{ width: 390, height: 844, scheme: 'dark', path: drawn }]);
  });

  it('carries the state of a state look onto its render, at the first size when it names no size', async () => {
    const { config, mounts, runs, epic } = await epicWithLook();
    const menu = attach(config, 'menu-open.png');
    const documents = looksOf([{ page: 'overview', picture: menu, state: 'menu-open' }]);
    const looks = await judgedLooks({ config, runs, documents }, epic, mounts, ['overview']);
    expect(looks[0]?.renders).toEqual([{ width: 1440, height: 900, scheme: 'light', path: menu, state: 'menu-open' }]);
  });

  it('judges a page with a person picture, a drawn picture at its own size and a state look, in that order', async () => {
    const { config, mounts, runs, epic } = await epicWithLook();
    const drawn = attach(config, 'overview-drawn.png');
    const menu = attach(config, 'menu-open.png');
    const documents = looksOf([
      { page: 'overview', picture: PICTURE },
      { page: 'overview', picture: drawn, scheme: 'dark', width: 390, height: 844 },
      { page: 'overview', picture: menu, state: 'menu-open' },
    ]);
    expect(await judgedLooks({ config, runs, documents }, epic, mounts, ['overview'])).toEqual([
      {
        page: 'overview',
        pictures: [PICTURE, drawn, menu],
        renders: [
          { width: 1440, height: 900, scheme: 'light', path: PICTURE },
          { width: 390, height: 844, scheme: 'dark', path: drawn },
          { width: 1440, height: 900, scheme: 'light', path: menu, state: 'menu-open' },
        ],
      },
    ]);
  });

  it('keeps the mockup rule for a checked page that has no picture', async () => {
    const { config, mounts, documents, runs, epic, clone } = await epicWithLook();
    writeFileSync(join(clone, 'design', 'mockups', 'run.html'), '<h1>Run, wider</h1>');
    const looks = await judgedLooks({ config, runs, documents }, epic, mounts, ['overview', 'run']);
    expect(looks.map((look) => [look.page, look.pictures ?? null])).toEqual([
      ['overview', [PICTURE]],
      ['run', null],
    ]);
  });
});
