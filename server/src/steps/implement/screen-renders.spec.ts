import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { AppConfig } from '../../config/env/env';
import { testEnv } from '../../config/env/env.spec-helpers';
import { imagesMount } from '../../agent/launch/args';
import { imagesDir } from '../../history/files/run-paths';
import type { EnvironmentConfig } from '../../environment/image/manifest-types';
import type { ModelStepContext } from '../agent-step';
import {
  implementationFor,
  type ImplementationResult,
} from '../../agent-result/definitions/implementation/implementation';
import { git } from '../../testing/git-fixture';
import { FakeScreenCapture } from '../../testing/fakes/fake-screen-capture';
import { RENDER_REQUESTS_PER_VISIT } from '../shared/screens/render-rounds';
import { answerRenders, referenceImages, renderOffer, type RenderOffer } from './screen-renders';

const KEY = 'PROJ-1';
const environment: EnvironmentConfig = {
  source: '.swarmloop.json',
  cache: [],
  checks: [],
  screens: {
    serve: 'x',
    url: 'http://localhost:1',
    pages: [
      { name: 'overview', path: '/', sizes: [{ width: 20, height: 10 }] },
      { name: 'backlog', path: '/backlog', sizes: [{ width: 8, height: 16 }] },
    ],
  },
};
const offer: RenderOffer = { tree: '/tree', environment, pages: ['overview'], references: [], looks: [] };
const asked = (value: unknown): Promise<string[]> => Promise.resolve(value ? [] : ['no value']);

let root = '';
let config: AppConfig;
let capture: FakeScreenCapture;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'swarmloop-renders-'));
  config = new AppConfig(testEnv({ SWARMLOOP_ROOT: root }));
  capture = new FakeScreenCapture(config);
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/** The agent's chat: each launch gets the next result, and records the prompt and the images mount a launch would build. */
function chat(results: Partial<ImplementationResult>[]) {
  const launches: { prompt: string; images: ReturnType<typeof imagesMount>; freshPrompt?: string }[] = [];
  const ctx = {
    launch: jest.fn((launch: { prompt: string; freshPrompt?: string }) => {
      launches.push({
        prompt: launch.prompt,
        freshPrompt: launch.freshPrompt,
        images: imagesMount(imagesDir(config, KEY)),
      });
      return Promise.resolve({ resultValue: results[launches.length - 1] });
    }),
  } as unknown as ModelStepContext;
  return { ctx, launches };
}

async function run(
  requests: Partial<ImplementationResult>[],
  first: Partial<ImplementationResult>,
  offered: RenderOffer = offer,
) {
  const { ctx, launches } = chat(requests);
  const workplace = { sameWorkplace: { mounts: [] }, executionRules: [] } as never;
  const prompt = {
    ask: { definition: implementationFor({ subtask: false, review: false, render: true }) },
    full: 'FULL',
    added: null,
  };
  const value = await answerRenders({ capture, offer: offered }, ctx, KEY, prompt, {
    workplace,
    asked,
    value: { implementation: [], summary: [], ...first },
  });
  return { value, launches };
}

describe('answerRenders', () => {
  it('captures the asked pages and continues the chat with the PNG paths and the images mount', async () => {
    expect(imagesMount(imagesDir(config, KEY))).toBeNull();
    const { value, launches } = await run([{ summary: ['done'] }], { render: ['overview'] });
    expect(capture.pageCalls).toEqual([
      expect.objectContaining({ key: KEY, step: 'implement', round: '1', pages: ['overview'] }),
    ]);
    expect(launches).toHaveLength(1);
    expect(launches[0]?.prompt).toContain('/work/brief/images/implement/1/overview-20x10-light.png');
    expect(launches[0]?.freshPrompt).toContain('FULL');
    expect(launches[0]?.images).toMatchObject({ containerPath: '/work/brief/images', readonly: true });
    expect(value.summary).toEqual(['done']);
  });

  it('names the mockup render of the same size beside the image of a judged page', async () => {
    const mockup = '/work/brief/images/plan/1/mockup-overview-20x10-light.png';
    const judged = {
      ...offer,
      looks: [{ page: 'overview', renders: [{ width: 20, height: 10, scheme: 'light' as const, path: mockup }] }],
    };
    const { launches } = await run([{}], { render: ['overview'] }, judged);
    expect(launches[0]?.prompt).toContain(
      `/work/brief/images/implement/1/overview-20x10-light.png (overview, 20x10, light; compare with the mockup render ${mockup})`,
    );
  });

  it('names the mockup render of a scheme beside the image of that scheme only', async () => {
    const dark = '/work/brief/images/plan/1/mockup-overview-20x10-dark.png';
    const screens = { ...environment.screens, schemes: ['light', 'dark'] } as NonNullable<EnvironmentConfig['screens']>;
    const render = { width: 20, height: 10, scheme: 'dark' as const, path: dark };
    const judged = {
      ...offer,
      environment: { ...environment, screens },
      looks: [{ page: 'overview', renders: [render] }],
    };
    const { launches } = await run([{}], { render: ['overview'] }, judged);
    const prompt = launches[0]?.prompt ?? '';
    expect(prompt).toContain('overview-20x10-light.png (overview, 20x10, light)');
    expect(prompt).toContain(`overview-20x10-dark.png (overview, 20x10, dark; compare with the mockup render ${dark})`);
  });

  it('names the approved picture beside the image of a page that has one', async () => {
    const picture = '/work/brief/epics/EPIC-1/attachments/overview.png';
    const judged = {
      ...offer,
      looks: [
        {
          page: 'overview',
          pictures: [picture],
          renders: [{ width: 20, height: 10, scheme: 'light' as const, path: picture }],
        },
      ],
    };
    const { launches } = await run([{}], { render: ['overview'] }, judged);
    expect(launches[0]?.prompt).toContain(
      `/work/brief/images/implement/1/overview-20x10-light.png (overview, 20x10, light; compare with the approved picture ${picture})`,
    );
  });

  it('names every approved picture of a page beside its image, the whole page and its pieces', async () => {
    const whole = '/work/brief/attachments/backlog-approved.png';
    const panel = '/work/brief/attachments/backlogs-panel-approved.png';
    const judged = {
      ...offer,
      looks: [
        {
          page: 'overview',
          pictures: [whole, panel],
          renders: [
            { width: 20, height: 10, scheme: 'light' as const, path: whole },
            { width: 20, height: 10, scheme: 'light' as const, path: panel },
          ],
        },
      ],
    };
    const { launches } = await run([{}], { render: ['overview'] }, judged);
    expect(launches[0]?.prompt).toContain(`compare with the approved picture ${whole}, ${panel})`);
  });

  it('names only the approved picture of the page beside its image, never the picture of a state of that page', async () => {
    const page = '/work/brief/attachments/overview.png';
    const state = '/work/brief/attachments/overview-menu.png';
    const judged = {
      ...offer,
      looks: [
        {
          page: 'overview',
          pictures: [page, state],
          renders: [
            { width: 20, height: 10, scheme: 'light' as const, path: page },
            { width: 20, height: 10, scheme: 'light' as const, state: 'menu', path: state },
          ],
        },
      ],
    };
    const { launches } = await run([{}], { render: ['overview'] }, judged);
    const prompt = launches[0]?.prompt ?? '';
    expect(prompt).toContain(`(overview, 20x10, light; compare with the approved picture ${page})`);
    expect(prompt).not.toContain(`approved picture ${state}`);
  });

  it('keeps the corrected checklist of an earlier result that a later result leaves out', async () => {
    const { value } = await run([{ summary: ['done'] }], { render: ['overview'], plan: ['- new item'] });
    expect(value.plan).toEqual(['- new item']);
  });

  it('sends the log when the render failed', async () => {
    capture.failWith = 'font Inter did not load';
    const { launches } = await run([{}], { render: ['overview'] });
    expect(launches[0]?.prompt).toContain('font Inter did not load');
  });

  it('names an unknown page and still renders the known one', async () => {
    const { launches } = await run([{}], { render: ['overview', 'billing'] });
    expect(launches[0]?.prompt).toContain('There is no page named billing');
    expect(capture.pageCalls[0]?.pages).toEqual(['overview']);
  });

  it('refuses in words a page of the project that the run was not asked to check', async () => {
    const { launches } = await run([{}], { render: ['backlog'] });
    expect(launches[0]?.prompt).toContain('There is no page named backlog in this run. The pages are: overview.');
    expect(capture.pageCalls).toEqual([]);
  });

  it('refuses the request after the last one in words and ends there', async () => {
    const again = { render: ['overview'] };
    const { value, launches } = await run([again, again, again, again, again], again);
    expect(capture.pageCalls).toHaveLength(RENDER_REQUESTS_PER_VISIT);
    expect(launches).toHaveLength(RENDER_REQUESTS_PER_VISIT + 1);
    expect(launches[RENDER_REQUESTS_PER_VISIT]?.prompt).toContain('No more renders');
    expect(value.render).toEqual(['overview']);
  });

  it('makes no capture for a result without render', async () => {
    const { launches } = await run([], {});
    expect(capture.pageCalls).toEqual([]);
    expect(launches).toEqual([]);
  });

  it('lets an unreachable renderer through to the wait', async () => {
    capture.capturePages = () => Promise.reject(new Error('DOCKER_UNAVAILABLE'));
    await expect(run([{}], { render: ['overview'] })).rejects.toThrow('DOCKER_UNAVAILABLE');
  });
});

describe('renderOffer', () => {
  function project(manifest: object): string {
    const repo = join(root, 'repo');
    mkdirSync(repo);
    git(repo, ['init', '-b', 'main']);
    writeFileSync(join(repo, '.swarmloop.json'), JSON.stringify(manifest));
    git(repo, ['add', '.']);
    git(repo, ['-c', 'user.email=a@b.c', '-c', 'user.name=A', 'commit', '-m', 'x']);
    return repo;
  }

  const screens = {
    serve: 'x',
    url: 'http://localhost:1',
    pages: [{ name: 'overview', path: '/', sizes: [{ width: 20, height: 10 }] }],
  };

  it('offers only the recorded pages of a project with screens', async () => {
    const repo = project({ version: 1, image: 'node:22', screens });
    const made = await renderOffer(
      [{ hostPath: repo, containerPath: '/work/repo' }],
      ['overview', 'unknown'],
      () => Promise.resolve(['/work/brief/images/plan/1/reference-overview-20x10.png']),
      () => Promise.resolve([]),
    );
    expect(made).toMatchObject({
      pages: ['overview'],
      references: ['/work/brief/images/plan/1/reference-overview-20x10.png'],
      looks: [],
    });
  });

  it('carries the pages judged by look that the provider names', async () => {
    const repo = project({ version: 1, image: 'node:22', screens });
    const looks = [
      {
        page: 'overview',
        renders: [{ width: 20, height: 10, scheme: 'light' as const, path: '/work/brief/images/plan/1/m.png' }],
      },
    ];
    const made = await renderOffer(
      [{ hostPath: repo, containerPath: '/work/repo' }],
      ['overview'],
      () => Promise.resolve([]),
      () => Promise.resolve(looks),
    );
    expect(made?.looks).toEqual(looks);
  });

  it('gives none without recorded pages or for a project without screens', async () => {
    const withScreens = project({ version: 1, image: 'node:22', screens });
    const mounts = [{ hostPath: withScreens, containerPath: '/work/repo' }];
    expect(
      await renderOffer(
        mounts,
        [],
        () => Promise.resolve([]),
        () => Promise.resolve([]),
      ),
    ).toBeNull();
    rmSync(withScreens, { recursive: true, force: true });
    const plain = project({ version: 1, image: 'node:22' });
    expect(
      await renderOffer(
        [{ hostPath: plain, containerPath: '/work/repo' }],
        ['overview'],
        () => Promise.resolve([]),
        () => Promise.resolve([]),
      ),
    ).toBeNull();
  });
});

describe('referenceImages', () => {
  it('lists the references and mockups of the run under the images mount', async () => {
    const folder = join(imagesDir(config, KEY), 'plan', '1');
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'reference-overview-20x10.png'), '');
    writeFileSync(join(folder, 'overview-20x10.png'), '');
    expect(await referenceImages(config, KEY)).toEqual(['/work/brief/images/plan/1/reference-overview-20x10.png']);
    expect(await referenceImages(config, 'PROJ-2')).toEqual([]);
  });
});
