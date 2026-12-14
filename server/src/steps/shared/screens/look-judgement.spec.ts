import { mkdirSync, writeFileSync } from 'fs';
import { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { AppConfig } from '../../../config/env/env';
import { testEnv } from '../../../config/env/env.spec-helpers';
import type { DocumentRepository } from '../../../history/documents/document.repository';
import type { RunEntity } from '../../../history/entities';
import { imagesDir } from '../../../history/files/run-paths';
import type { RunRepository } from '../../../history/runs/run.repository';
import { git, repoTemplate } from '../../../testing/git-fixture';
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
    render('1', 'mockup-overview-1440x900.png');
    const newest = render('2', 'mockup-overview-1440x900.png');
    const small = render('1', 'reference-overview-390x844.png');
    const documents = documentsOf({ 'PROJ-1': planOf(MOCKUP, 'dashboard/app/page.tsx') });
    expect(await judgedLooks({ config, runs: noRuns, documents }, run('PROJ-1'), mounts, ['overview'])).toEqual([
      {
        page: 'overview',
        renders: [
          { width: 1440, height: 900, path: newest },
          { width: 390, height: 844, path: small },
        ],
      },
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
