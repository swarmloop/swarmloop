import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'fs';
import { runSettingsOf } from '../../testing/run-settings.spec-helpers';
import { join } from 'path';
import { AppConfig } from '../../config/env/env';
import { testEnv } from '../../config/env/env.spec-helpers';
import { ERROR_CODES } from '../../contract/reasons/error-codes';
import { fileRoute } from '../../contract/documents/run-files';
import { untilSignal } from '../../core/errors/halted-runs';
import { SwarmloopError } from '../../core/errors/swarmloop-error';
import type { RunEntity } from '../../history/entities';
import { settleAfterHalt } from '../../testing/halt-clock.spec-helpers';
import type { RunRepository } from '../../history/runs/run.repository';
import { CheckNetworks } from '../../sandbox/containers/check-network';
import { ServicesFailed } from '../services/failed';
import type { ProjectServices, ServicesScope } from '../services/with-services';
import type { Egress } from '../../sandbox/containers/egress';
import type { RenderRequest, RendererClient } from '../../sandbox/render/renderer-client';
import type { SandboxService } from '../../sandbox/sandbox.service';
import type { EnvironmentService } from '../environment.service';
import type { ScreensConfig } from '../image/manifest-types';
import type { CapturePagesInput, RenderDrawingInput } from './capture-types';
import { CaptureService } from './capture-service';
import { repositoryScreens } from './repository-screens';
import { BUILD, NAME, screens as baseScreens, setupServing, type ServingOptions } from './serve-container.spec-helpers';
import type { StatedAnswer } from '../../contract/settled/answers';
import { git } from '../../testing/git-fixture';

const ADDRESS = '10.9.0.7';
const SERVICE_ADDRESS = '10.9.0.9';

const BASE_LINE: StatedAnswer = { method: 'GET', path: '/api/base', status: 403 };
const TREE_LINE: StatedAnswer = { method: 'GET', path: '/api/tree', status: 404 };
const BRIEF_LINE: StatedAnswer = { method: 'GET', path: '/api/brief', status: 'empty' };

/** The screens of the spec with the `home` page stating `answers`. */
function homeStating(answers: StatedAnswer[]): Partial<ScreensConfig> {
  return { pages: baseScreens.pages.map((page) => (page.name === 'home' ? { ...page, answers } : page)) };
}

/** A base manifest whose `home` page states `answers`, committed as the run's base. */
function baseManifest(answers: StatedAnswer[]): string {
  const screens = {
    serve: 'npm start',
    url: 'http://localhost:3000',
    pages: [{ name: 'home', path: '/', sizes: [{ width: 1440, height: 900 }], answers }],
  };
  return JSON.stringify({ version: 1, image: 'node:22', screens });
}

interface Options extends ServingOptions {
  screens?: Partial<ScreensConfig>;
  /** The text of the base manifest, committed in the tree: the commit the run's checks measure from. */
  base?: string;
  /** What the renderer answers to a render, or a failure to throw. The signal is the run's halt. */
  render?: (request: RenderRequest, signal?: AbortSignal) => Promise<{ ok: boolean; log: string }>;
  egress?: boolean;
  /** The run row is missing. */
  noRun?: boolean;
  /** The project names the service `web` in its head: it starts beside the app, or fails to start with this error. */
  services?: { failure?: ServicesFailed };
}

function setup(options: Options = {}) {
  const serving = setupServing(options);
  const { root } = serving;
  const tree = join(root, 'worktrees', 'r1', 'demo');
  mkdirSync(tree, { recursive: true });
  let base: string | undefined;
  if (options.base !== undefined) {
    git(tree, ['init', '-b', 'main']);
    writeFileSync(join(tree, '.swarmloop.json'), options.base);
    git(tree, ['add', '.']);
    git(tree, ['-c', 'user.email=a@b.c', '-c', 'user.name=A', 'commit', '-m', 'base']);
    base = git(tree, ['rev-parse', 'HEAD']);
  }
  const docker: string[][] = [];
  const networks = new CheckNetworks({
    docker: (args) => {
      docker.push(args);
      const address = args.at(-1)?.endsWith('-web') ? SERVICE_ADDRESS : ADDRESS;
      return Promise.resolve(args[0] === 'inspect' ? `${address}\n` : '');
    },
    egress: () => (options.egress === false ? null : ({ ensure: () => Promise.resolve() } as unknown as Egress)),
    ready: () => Promise.resolve(),
  });
  const answer = options.render ?? (() => Promise.resolve({ ok: true, log: 'rendered' }));
  const halt = new AbortController();
  const render = jest.fn<ReturnType<NonNullable<Options['render']>>, [RenderRequest]>(answer);
  const prepared = () =>
    Promise.resolve({
      launch: serving.deps.launch,
      record: { repo: 'demo', config: { version: 1 }, ref: base },
      origins: [] as string[],
      ...(options.services
        ? { services: { config: { compose: 'compose.yaml', use: { web: {} } }, commit: 'c1' } }
        : {}),
    });
  const withServices = jest.fn((_input: unknown, use: (scope: ServicesScope | undefined) => Promise<unknown>) => {
    if (options.services?.failure) {
      return Promise.reject(options.services.failure);
    }
    const scope = options.services && { addresses: [SERVICE_ADDRESS], launch: { hosts: [], env: [], volumes: [] } };
    return use(scope);
  });
  const checkImage = jest.fn(prepared);
  const agents = 'codex:m';
  const config = new AppConfig(
    testEnv({ AGENTS_PLAN: agents, AGENTS_IMPLEMENT: agents, AGENTS_REVIEW: agents, SWARMLOOP_ROOT: root }),
  );
  const service = new CaptureService(
    config,
    serving.clock,
    serving.sandbox as unknown as SandboxService,
    networks,
    { render } as unknown as RendererClient,
    { checkImage } as unknown as EnvironmentService,
    {
      findRun: () => Promise.resolve(options.noRun ? null : ({ key: 'r1', targetPath: null } as RunEntity)),
    } as unknown as RunRepository,
    {
      halted: serving.halted,
      onHalted: () => undefined,
      signal: () => halt.signal,
      haltOf: () => null,
    },
    { withServices } as unknown as ProjectServices,
    runSettingsOf(),
  );
  const screens: ScreensConfig = { ...baseScreens, ...options.screens, ...(options.build ? { build: BUILD } : {}) };
  const environment = { source: 'manifest', cache: [], checks: [], screens };
  const call = (pages = ['home'], extra: Partial<CapturePagesInput> = {}) =>
    service.capturePages({ key: 'r1', step: 'checks', round: '1', environment, tree, pages, ...extra });
  return {
    service,
    call,
    render,
    docker,
    tree,
    checkImage,
    withServices,
    root,
    environment,
    halt,
    sandbox: serving.sandbox,
    events: serving.events,
    serveLaunches: serving.launches,
    buildStarted: serving.buildStarted,
  };
}

/** The request of the n-th render call. */
function sent(render: jest.Mock<unknown, [RenderRequest]>, index = 0): RenderRequest {
  const request = render.mock.calls[index]?.[0];
  if (!request) {
    throw new Error(`render call ${index} was not made`);
  }
  return request;
}

/** An HTML file of a drawing in the run's images folder, where the plan keeps it beside its renders. */
function drawingFile(root: string, name: string): string {
  const folder = join(root, 'data', 'runs', 'r1', 'images', 'plan', '1');
  mkdirSync(folder, { recursive: true });
  const file = join(folder, `${name}.html`);
  writeFileSync(file, '<h1>x</h1>');
  return file;
}

describe('CaptureService stated answers', () => {
  it('splits the answers a page states by the base and the brief, and renders the request with the split', async () => {
    const { call, render } = setup({
      base: baseManifest([BASE_LINE]),
      screens: homeStating([BASE_LINE, TREE_LINE, BRIEF_LINE]),
    });
    await call(['home'], { named: [{ page: 'home', ...BRIEF_LINE }] });
    expect(sent(render).answers).toEqual({ counted: [BASE_LINE, BRIEF_LINE], uncounted: [TREE_LINE] });
  });

  it.each([
    ['without a base commit', {}],
    ['with a base manifest that does not parse', { base: '{ not json' }],
  ])('counts only the lines the brief names %s', async (_name, base) => {
    const { call, render } = setup({ ...base, screens: homeStating([BASE_LINE, BRIEF_LINE]) });
    await call(['home'], { named: [{ page: 'home', ...BRIEF_LINE }] });
    expect(sent(render).answers).toEqual({ counted: [BRIEF_LINE], uncounted: [BASE_LINE] });
  });

  it('captures the sizes and the scheme of an uncommitted edit of screens, read from the tree', async () => {
    const base = JSON.stringify({ version: 1, image: 'node:22', screens: baseScreens });
    const { call, render, tree } = setup({ base });
    const edited = {
      ...baseScreens,
      pages: [{ name: 'home', path: '/', sizes: [{ width: 390, height: 844 }] }],
      schemes: ['dark'],
    };
    writeFileSync(join(tree, '.swarmloop.json'), JSON.stringify({ version: 1, image: 'node:22', screens: edited }));
    const read = await repositoryScreens(tree);
    if (!read) {
      throw new Error('the edited screens were not read');
    }
    await call(['home'], { environment: read.environment, version: read.version });
    expect(sent(render).sizes.map(({ width, height }) => ({ width, height }))).toEqual([{ width: 390, height: 844 }]);
    expect(sent(render).scheme).toBe('dark');
  });

  it('sends a page that states no answers without answers', async () => {
    const { call, render } = setup({ base: '{ not json' });
    await call(['home']);
    expect(sent(render)).not.toHaveProperty('answers');
  });

  it('says in a failed picture the page and the version of the screens it was read from', async () => {
    const { call } = setup({ render: () => Promise.resolve({ ok: false, log: 'the page answered 500' }) });
    const done = await call(['home'], { version: 'the tree as it is (abc1234)' });
    expect(done.ok).toBe(false);
    expect(done.log).toContain('home, light, screens read from the tree as it is (abc1234): the page answered 500');
  });
});

const gone = (docker: string[][]) =>
  docker.some((args) => args[1] === 'rm' && args[2]?.startsWith('swarmloop-check-r1-'));

describe('CaptureService', () => {
  describe('pages', () => {
    it('keeps the requests of a render that went through with the run, next to its images', async () => {
      const { call, root } = setup({
        render: () => Promise.resolve({ ok: true, log: 'requests of the render:\nGET cdn.example.com refused r1' }),
      });
      const result = await call();
      expect(result.ok).toBe(true);
      const kept = readFileSync(join(root, 'data', 'runs', 'r1', 'images', 'checks', '1', 'pages.log'), 'utf8');
      expect(kept).toContain('GET cdn.example.com refused r1');
    });

    it('a capture of a project with a screens build builds first, then serves and renders its pages', async () => {
      const { call, render, serveLaunches } = setup({ build: { output: 'built', code: 0, takesMs: 120_000 } });
      const result = await call();
      expect(result.ok).toBe(true);
      expect(result.images.map((image) => image.screen)).toEqual(['home']);
      expect(sent(render).source).toEqual({ url: `http://${ADDRESS}:3921/` });
      expect(serveLaunches.map((launch) => launch.project?.shell)).toEqual([BUILD, 'npm run serve']);
    });

    it('a failed screens build is a failed capture with its output, and nothing is rendered', async () => {
      const { call, serveLaunches } = setup({ build: { output: 'Type error', code: 2 } });
      const result = await call();
      expect(result.ok).toBe(false);
      expect(result.images).toEqual([]);
      expect(result.log).toContain('exit 2');
      expect(result.log).toContain('Type error');
      expect(serveLaunches.map((launch) => launch.project?.shell)).toEqual([BUILD]);
    });

    it('a screens build that a person stops rejects with the halt, and nothing is rendered', async () => {
      jest.useFakeTimers();
      try {
        const { call, render, halt, buildStarted } = setup({ build: { output: 'building', code: 0, hangs: true } });
        const reason = new Error('halted');
        const pending = call().catch((error: unknown) => error);
        await buildStarted;
        const { value } = await settleAfterHalt(halt, reason, pending);
        expect(value).toBe(reason);
        expect(render).not.toHaveBeenCalled();
      } finally {
        jest.useRealTimers();
      }
    });

    it('refuses a key that is not a run', async () => {
      const { call } = setup({ noRun: true });
      await expect(call(['home'])).rejects.toThrow('r1 is not a run: no screens to capture');
    });

    it('renders each page at each of its sizes into images/<step>/<round>/ and names them for the run', async () => {
      const pages = [
        {
          name: 'home',
          path: '/',
          sizes: [
            { width: 1440, height: 900 },
            { width: 390, height: 844 },
          ],
        },
        { name: 'detail', path: '/runs/1', sizes: [{ width: 1440, height: 900 }] },
      ];
      const { call, render, root } = setup({ screens: { pages } });
      const result = await call(['home', 'detail']);
      expect(result.ok).toBe(true);
      expect(result.images.map((image) => [image.screen, image.width, image.height, image.kind, image.path])).toEqual([
        ['home', 1440, 900, 'screenshot', fileRoute('r1', 'images', 'checks/1/home-1440x900-light.png')],
        ['home', 390, 844, 'screenshot', fileRoute('r1', 'images', 'checks/1/home-390x844-light.png')],
        ['detail', 1440, 900, 'screenshot', fileRoute('r1', 'images', 'checks/1/detail-1440x900-light.png')],
      ]);
      expect(result.images[0]).toMatchObject({ step: 'checks', round: '1' });
      const first = sent(render, 0);
      expect(first.run).toBe('r1');
      expect(first.source).toEqual({ url: `http://${ADDRESS}:3921/` });
      expect(first.sizes.map((size) => size.output)).toEqual([
        join(root, 'data', 'runs', 'r1', 'images', 'checks', '1', 'home-1440x900-light.png'),
        join(root, 'data', 'runs', 'r1', 'images', 'checks', '1', 'home-390x844-light.png'),
      ]);
      expect(sent(render, 1).source).toEqual({
        url: `http://${ADDRESS}:3921/runs/1`,
      });
    });

    it('renders each page once in each scheme the screens name, and names each file and image for it', async () => {
      const pages = [{ name: 'home', path: '/', sizes: [{ width: 1440, height: 900 }] }];
      const { call, render, root } = setup({ screens: { pages, schemes: ['light', 'dark'] } });
      const result = await call(['home']);
      expect(render.mock.calls.map(([request]) => request.scheme)).toEqual(['light', 'dark']);
      expect(result.images.map((image) => [image.scheme, image.path])).toEqual([
        ['light', fileRoute('r1', 'images', 'checks/1/home-1440x900-light.png')],
        ['dark', fileRoute('r1', 'images', 'checks/1/home-1440x900-dark.png')],
      ]);
      expect(sent(render, 1).sizes.map((size) => size.output)).toEqual([
        join(root, 'data', 'runs', 'r1', 'images', 'checks', '1', 'home-1440x900-dark.png'),
      ]);
    });

    it('draws a project without schemes in light only', async () => {
      const { call, render } = setup();
      const result = await call(['home']);
      expect(render.mock.calls.map(([request]) => request.scheme)).toEqual(['light']);
      expect(result.images.map((image) => image.scheme)).toEqual(['light']);
    });

    it('renders the known page and names the unknown one in the log', async () => {
      const { call, render } = setup();
      const result = await call(['home', 'missing']);
      expect(result.ok).toBe(true);
      expect(render).toHaveBeenCalledTimes(1);
      expect(result.images.map((image) => image.screen)).toEqual(['home']);
      expect(result.log).toContain('the project names no screen page: missing');
    });

    it('keeps ok false and names every page when only unknown pages are asked', async () => {
      const { call, render } = setup();
      const result = await call(['gone', 'missing']);
      expect(result.ok).toBe(false);
      expect(render).not.toHaveBeenCalled();
      expect(result.log).toContain('gone, missing');
    });

    it('serves the pages on a check network of its own that is gone, with the container, after the call', async () => {
      const { call, docker, sandbox, events } = setup();
      await call();
      const create = docker.find((args) => args[1] === 'create');
      expect(create).toContain('--internal');
      expect(sandbox.spawn.mock.calls[0]?.[0]).toMatchObject({ network: create?.at(-1) });
      expect(sandbox.kill).toHaveBeenCalledTimes(1);
      expect(events).toEqual(['kill', 'closed']);
      expect(gone(docker)).toBe(true);
    });

    it('lets the page reach the container address and the allowed hosts of the project, and refuses the others in its log', async () => {
      process.env.PROJECT_HOSTS_ALLOW = 'cdn.example.com';
      try {
        const { call, render } = setup({
          screens: { hosts: ['cdn.example.com', 'evil.example.org', 'swarmloop-server.local'] },
          render: () =>
            Promise.resolve({
              ok: true,
              log: 'requests of the render:\nGET evil.example.org refused r1',
            }),
        });
        const result = await call();
        expect(sent(render, 0).hosts).toEqual([ADDRESS, 'cdn.example.com']);
        expect(result.log).toContain('refused host evil.example.org: it is not in PROJECT_HOSTS_ALLOW');
        expect(result.log).toContain('refused host swarmloop-server.local: it is a local address');
        expect(result.log).toContain('GET evil.example.org refused r1');
      } finally {
        delete process.env.PROJECT_HOSTS_ALLOW;
      }
    });

    describe("with the project's services", () => {
      const urlOfService = { screens: { url: 'http://web:3921' } };

      it("starts them in its own network and gives the renderer their addresses after the app's", async () => {
        const { call, render, withServices } = setup({ services: {} });
        const result = await call();
        expect(result.ok).toBe(true);
        expect(withServices.mock.calls[0]?.[0]).toMatchObject({
          key: 'r1',
          step: 'checks',
          services: { compose: 'compose.yaml', use: { web: {} } },
          repo: { commit: 'c1' },
          served: { cpuSlice: null },
        });
        expect(sent(render).hosts).toEqual([ADDRESS, SERVICE_ADDRESS]);
      });

      it('serves a screens url that names a service from the address of that service', async () => {
        const { call, render } = setup({ services: {}, ...urlOfService });
        await call();
        expect(sent(render).source).toEqual({ url: `http://${SERVICE_ADDRESS}:3921/` });
        expect(sent(render).hosts[0]).toBe(SERVICE_ADDRESS);
      });

      it('is a failed capture with the message of a service that does not start, and renders nothing', async () => {
        const failure = new ServicesFailed('service web did not start:\nboom');
        const { call, render, docker } = setup({ services: { failure } });
        const result = await call();
        expect(result.ok).toBe(false);
        expect(result.images).toEqual([]);
        expect(result.log).toContain('service web did not start:\nboom');
        expect(result.servicesFailed).toBe(true);
        expect(render).not.toHaveBeenCalled();
        expect(gone(docker)).toBe(true);
      });

      it('starts none for a project that names none', async () => {
        const { call, render } = setup();
        await call();
        expect(sent(render).hosts).toEqual([ADDRESS]);
      });
    });

    it('fails with the output of a serve command that exits, renders nothing and removes the network', async () => {
      const { call, render, docker } = setup({ exits: { output: 'port in use', code: 3 } });
      const result = await call();
      expect(result.ok).toBe(false);
      expect(result.log).toContain('port in use');
      expect(render).not.toHaveBeenCalled();
      expect(gone(docker)).toBe(true);
    });

    it('fails with the log of a sign-in command that fails and renders nothing', async () => {
      const { call, render } = setup({ screens: { signIn: { command: 'bad' } } });
      const result = await call();
      expect(result.ok).toBe(false);
      expect(result.log).toContain('sign-in command failed (exit 4)');
      expect(render).not.toHaveBeenCalled();
    });

    it('hands the sign-in form of the config to the renderer, on the address of the container', async () => {
      const signIn = { page: '/login', fields: { '#user': 'test' }, submit: '#go' };
      const { call, render } = setup({ screens: { signIn } });
      await call();
      expect(sent(render, 0).signIn).toEqual({
        url: `http://${ADDRESS}:3921/login`,
        fields: { '#user': 'test' },
        submit: '#go',
      });
    });

    it('fails with the log of a page that rendered and failed, and keeps no image of it', async () => {
      const { call } = setup({ render: () => Promise.resolve({ ok: false, log: 'font did not load: Plex Sans' }) });
      const result = await call();
      expect(result.ok).toBe(false);
      expect(result.images).toEqual([]);
      expect(result.log).toContain('font did not load: Plex Sans');
    });

    it('passes the font files of the repository to the renderer', async () => {
      const { call, render, tree } = setup({ screens: { fonts: ['fonts/a.woff2'] } });
      mkdirSync(join(tree, 'fonts'));
      writeFileSync(join(tree, 'fonts', 'a.woff2'), 'x');
      await call();
      const fonts = sent(render, 0).fonts;
      expect(fonts).toHaveLength(1);
      expect(fonts[0]).toMatch(/fonts\/a\.woff2$/);
    });

    it('fails with the name of a font file that leaves the worktree, and renders nothing', async () => {
      const { call, render, tree } = setup({ screens: { fonts: ['fonts/b.woff2'] } });
      mkdirSync(join(tree, 'fonts'));
      writeFileSync(join(tree, '..', 'outside.woff2'), 'x');
      symlinkSync(join(tree, '..', 'outside.woff2'), join(tree, 'fonts', 'b.woff2'));
      const result = await call();
      expect(result.ok).toBe(false);
      expect(result.log).toContain('fonts/b.woff2');
      expect(render).not.toHaveBeenCalled();
    });

    it('lets an unreachable renderer through as DOCKER_UNAVAILABLE, with the network and the container gone', async () => {
      const unavailable = new SwarmloopError('the renderer did not answer', { code: ERROR_CODES.DOCKER_UNAVAILABLE });
      const { call, docker, sandbox } = setup({ render: () => Promise.reject(unavailable) });
      await expect(call()).rejects.toBe(unavailable);
      expect(sandbox.kill).toHaveBeenCalledTimes(1);
      expect(gone(docker)).toBe(true);
    });

    it('stops with the plain error and starts nothing when the egress proxy is off', async () => {
      const { call, sandbox } = setup({ egress: false });
      await expect(call()).rejects.toThrow('egress proxy');
      expect(sandbox.spawn).not.toHaveBeenCalled();
    });

    it('fails with a log, and starts nothing, for a page the project does not name', async () => {
      const { call, sandbox } = setup();
      const result = await call(['nowhere']);
      expect(result.ok).toBe(false);
      expect(result.log).toContain('nowhere');
      expect(sandbox.spawn).not.toHaveBeenCalled();
    });
  });

  describe('drawings', () => {
    /** Draws `home--tab` of `home` from its HTML file in the run's images folder, unless the test names other input. */
    function draw(made: ReturnType<typeof setup>, overrides: Partial<RenderDrawingInput> = {}) {
      return made.service.renderDrawing({
        key: 'r1',
        step: 'plan',
        round: '1',
        environment: made.environment,
        tree: made.tree,
        page: 'home',
        name: 'home--tab',
        htmlFile: drawingFile(made.root, 'home--tab'),
        ...overrides,
      });
    }

    it('renders the HTML file at each size of its page, with no network and no container, with the fonts of the worktree', async () => {
      const pages = [
        {
          name: 'home',
          path: '/',
          sizes: [
            { width: 1440, height: 900 },
            { width: 390, height: 844 },
          ],
        },
      ];
      const made = setup({ screens: { pages, fonts: ['fonts/a.woff2'] } });
      mkdirSync(join(made.tree, 'fonts'));
      writeFileSync(join(made.tree, 'fonts', 'a.woff2'), 'x');
      const htmlFile = drawingFile(made.root, 'home--tab');
      const result = await draw(made, { htmlFile });
      expect(result.images.map((image) => [image.width, image.height])).toEqual([
        [1440, 900],
        [390, 844],
      ]);
      const request = sent(made.render, 0);
      expect(request.source).toEqual({ htmlFile });
      expect(request.hosts).toEqual([]);
      expect(request.fonts).toHaveLength(1);
      expect(request.fonts[0]).toMatch(/fonts\/a\.woff2$/);
      expect(made.docker).toEqual([]);
      expect(made.sandbox.spawn).not.toHaveBeenCalled();
    });

    it('gives each scheme of the screens its own PNG, named for the drawing and kept as its screen', async () => {
      const pages = [{ name: 'home', path: '/', sizes: [{ width: 1440, height: 900 }] }];
      const made = setup({ screens: { pages, schemes: ['light', 'dark'] } });
      const result = await draw(made);
      expect(made.render.mock.calls.map(([request]) => request.scheme)).toEqual(['light', 'dark']);
      expect(result.images.map((image) => [image.kind, image.screen, image.scheme, image.path])).toEqual([
        ['drawing', 'home--tab', 'light', fileRoute('r1', 'images', 'plan/1/drawing-home--tab-1440x900-light.png')],
        ['drawing', 'home--tab', 'dark', fileRoute('r1', 'images', 'plan/1/drawing-home--tab-1440x900-dark.png')],
      ]);
      expect(sent(made.render, 1).sizes.map((size) => size.output)).toEqual([
        join(made.root, 'data', 'runs', 'r1', 'images', 'plan', '1', 'drawing-home--tab-1440x900-dark.png'),
      ]);
    });

    it('draws a page the screens lack at 1440x900 and 390x844', async () => {
      const made = setup();
      const result = await draw(made, { page: 'new', name: 'new', htmlFile: drawingFile(made.root, 'new') });
      expect(result.images.map((image) => [image.screen, image.width, image.height])).toEqual([
        ['new', 1440, 900],
        ['new', 390, 844],
      ]);
    });

    it('reports a drawing file that is missing, and renders nothing', async () => {
      const made = setup();
      const htmlFile = join(made.root, 'data', 'runs', 'r1', 'images', 'plan', '1', 'gone.html');
      const result = await draw(made, { htmlFile });
      expect(result).toEqual({ ok: false, images: [], log: `${htmlFile} is not a file` });
      expect(made.render).not.toHaveBeenCalled();
    });

    it('keeps the log of a drawing as drawing-<name>.log beside its images, a failed render too', async () => {
      const made = setup({ render: () => Promise.resolve({ ok: false, log: 'font did not load: Plex Sans' }) });
      await draw(made);
      const kept = readFileSync(
        join(made.root, 'data', 'runs', 'r1', 'images', 'plan', '1', 'drawing-home--tab.log'),
        'utf8',
      );
      expect(kept).toContain('font did not load: Plex Sans');
    });

    it('lets an unreachable renderer through as DOCKER_UNAVAILABLE', async () => {
      const unavailable = new SwarmloopError('the renderer did not answer', { code: ERROR_CODES.DOCKER_UNAVAILABLE });
      const made = setup({ render: () => Promise.reject(unavailable) });
      await expect(draw(made)).rejects.toBe(unavailable);
    });
  });

  describe('a halt of the run during a render', () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    it('rejects with the halt, kills the serve container and drops the network', async () => {
      let rendering = () => undefined as void;
      const started = new Promise<void>((resolve) => {
        rendering = resolve;
      });
      const { call, halt, sandbox, docker } = setup({
        render: (_request, signal) => {
          rendering();
          return untilSignal(new Promise<{ ok: boolean; log: string }>(() => undefined), signal);
        },
      });
      const reason = new Error('halted');
      const pending = call();
      await started;
      const { value } = await settleAfterHalt(halt, reason, pending);
      expect(value).toBe(reason);
      expect(sandbox.kill).toHaveBeenCalledWith(NAME);
      expect(docker).toContainEqual(['network', 'rm', 'swarmloop-check-r1-1']);
    });
  });
});
