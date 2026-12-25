import 'reflect-metadata';
import { mkdirSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import { DataSource } from 'typeorm';
import { AppConfig } from '../config/env/env';
import type { RunFilesView } from '../contract/documents/run-files';
import { CheckNetworks } from '../sandbox/containers/check-network';
import type { Egress } from '../sandbox/containers/egress';
import { RendererUnavailable } from '../sandbox/render/renderer-unavailable';
import { RendererClient } from '../sandbox/render/renderer-client';
import { FilesController } from '../api/files/files.controller';
import { ReportPasses } from '../api/files/report-passes';
import { AuthService } from '../auth/sessions/auth.service';
import { Clock } from '../core/clock';
import { RunFiles } from '../api/files/run-files';
import { AttachmentStore } from '../history/files/attachment-store';
import { DocumentRepository } from '../history/documents/document.repository';
import { RunRepository } from '../history/runs/run.repository';
import { FlakyTestEntity } from '../history/stats/flaky-test.entity';
import type { SandboxLaunch } from '../sandbox/launch/launch';
import { planFields, withPlan } from '../steps/plan/record';
import { checkDocker } from './check-docker.spec-helpers';
import { createFlowHarness } from './flow-harness';
import { BlockAgentRunner } from './result-answer';
import { remember } from './runs.spec-helpers';

// The app of the project is served in its check image; here it answers at once on its own address.
jest.mock('../environment/screens/serve-container', () => ({
  serveOn: async (
    _network: unknown,
    _deps: unknown,
    use: (app: unknown) => Promise<unknown>,
  ): Promise<{ ok: true; value: unknown }> => ({
    ok: true,
    value: await use({
      address: '10.1.0.2',
      base: 'http://10.1.0.2:3000/',
      exec: async () => ({ exitCode: 0, tail: '' }),
      log: () => 'served',
      session: { containerPath: '/tmp/session.json', hostPath: '/nowhere' },
    }),
  }),
}));

const KEY = 'PROJ-490';
const REPO = 'demo';
const E2E = 'npx e2e run';
const CHANGED = 'src/billing/invoice.ts';
const manifest = {
  '.swarmloop.json': JSON.stringify({
    version: 1,
    image: 'node:22-bookworm',
    checks: [{ run: E2E, name: 'e2e', browser: true }],
    screens: {
      serve: 'npm start',
      url: 'http://localhost:3000',
      pages: [{ name: 'overview', path: '/', sizes: [{ width: 20, height: 10 }] }],
    },
  }),
};

describe('a browser check runs on the renderer with the app, keeps its files and is judged like any check', () => {
  let flow: Awaited<ReturnType<typeof createFlowHarness>>;
  let blocks: BlockAgentRunner;
  const launches: SandboxLaunch[] = [];
  const doors: { door: string; target: string }[] = [];
  let released = 0;
  let exits: number[] = [];
  let contexts: unknown[] = [];

  afterEach(() => {
    jest.restoreAllMocks();
  });

  /** The app is up on a repository with the manifest; the browser check ends with the next of `codes` and writes its files. */
  async function boot(codes: number[]) {
    exits = [...codes];
    launches.length = 0;
    doors.length = 0;
    released = 0;
    contexts = [];
    blocks = new BlockAgentRunner();
    const docker = checkDocker((launch) => (launch.project?.shell === E2E ? (exits.shift() ?? 0) : 0)).calls;
    const egress = {
      openCdpDoor: async (door: { door: string; target: string }) => {
        doors.push(door);
        return {
          release: () => {
            released += 1;
          },
        };
      },
    };
    flow = await createFlowHarness(KEY, {
      blocks,
      realImplement: 'all',
      realReview: true,
      realSteps: ['checks'],
      repoFiles: manifest,
      sandboxCalls: {
        ...docker,
        spawn: (launch: SandboxLaunch) => {
          if (launch.project?.shell === E2E) {
            launches.push(launch);
            const out = join(launch.mounts[0].hostPath, 'test-results');
            mkdirSync(out, { recursive: true });
            writeFileSync(join(out, 'home.png'), 'png');
            writeFileSync(join(out, 'tool.exe'), 'binary');
          }
          return docker.spawn(launch);
        },
      },
    });
    const app = flow.app.app;
    jest.spyOn(app.get(CheckNetworks), 'withNetwork').mockImplementation(async (_key, _runtime, use) =>
      use({
        name: 'swarmloop-check-r1-1',
        egress: egress as unknown as Egress,
        addressOf: async () => '10.1.0.2',
        egressAddress: async () => '10.1.0.1',
      }),
    );
    jest.spyOn(app.get(RendererClient), 'openCheckBrowser').mockImplementation(async (request, use) => {
      contexts.push(request);
      return use({ target: '198.19.0.4:9001' });
    });
    jest.spyOn(app.get(RendererClient), 'stillDown').mockResolvedValue(null);
    const delegate = blocks.run.bind(blocks);
    // Every implement launch changes the file, as an agent that fixes a returned check does: an answer that left the files as the return found them is refused.
    let edits = 0;
    jest.spyOn(blocks, 'run').mockImplementation((input) => {
      if (input.step === 'implement') {
        edits += 1;
        mkdirSync(dirname(join(flow.tree, CHANGED)), { recursive: true });
        writeFileSync(join(flow.tree, CHANGED), `export const invoice = ${edits};\n`);
      }
      return delegate(input);
    });
  }

  async function start(): Promise<void> {
    const documents = flow.app.app.get(DocumentRepository);
    const run = await remember(flow.app.app.get(RunRepository), documents, KEY, 'implement', 'waiting');
    const body = (await documents.latestBody(KEY, 'requirements')) ?? '';
    const plan = { ...planFields([`change the invoice - files: ${CHANGED} - proof: x`]), decision: 'approve' as const };
    await documents.putDocument(run, 'requirements', withPlan(body, plan));
    await flow.person('resume');
  }

  const runOf = () => flow.app.app.get(RunRepository).findRun(KEY);
  /** What GET runs/:key/files answers: the controller of that route over the app's own stores. */
  const filesOf = (): Promise<RunFilesView> => {
    const app = flow.app.app;
    const runFiles = new RunFiles(app.get(AppConfig), app.get(RunRepository), app.get(AttachmentStore));
    return new FilesController(
      app.get(AppConfig),
      runFiles,
      app.get(AuthService),
      new ReportPasses(app.get(Clock)),
    ).list(KEY);
  };

  it('gives the command its network and the two variables, keeps the images and lists them with the run', async () => {
    await boot([0]);
    await start();

    expect(launches).toHaveLength(1);
    expect(launches[0].network).toBe('swarmloop-check-r1-1');
    expect(launches[0].env).toEqual([
      { name: 'SWARMLOOP_CDP_URL', value: 'http://10.1.0.1:9222' },
      { name: 'SWARMLOOP_APP_URL', value: 'http://10.1.0.2:3000/' },
    ]);
    expect(doors).toEqual([{ door: '10.1.0.1', target: '198.19.0.4:9001' }]);
    expect(released).toBe(1);
    expect(contexts).toHaveLength(1);
    const view = await filesOf();
    const files = view.checkFiles;
    expect(files.map((file) => [file.attempt, file.repo, file.command, file.kind, file.name])).toEqual([
      [1, REPO, E2E, 'image', 'home.png'],
    ]);
    expect((await runOf())?.status).toBe('done');
  });

  it('returns a failing check to implement with its files, and runs it again on the fixed tree, where a pass is no flaky pass', async () => {
    await boot([1, 0]);
    await start();

    const implement = blocks.prompts.filter((launch) => launch.step === 'implement');
    expect(implement[1]?.prompt).toContain(`/work/brief/images/check-files/1/${REPO}/0/home.png`);
    expect(implement[1]?.prompt).toContain('Files of this check (1 kept, 1 other files not kept)');
    expect(launches).toHaveLength(2);
    const rows = await flow.app.app.get(DataSource).getRepository(FlakyTestEntity).find();
    // The fix changed the files, so the pass is not on the tree that failed; a pass on the same tree is the flaky case of browser-flaky.spec.ts.
    expect(rows).toEqual([]);
    expect((await runOf())?.attemptsChecks).toBe(1);
    expect((await runOf())?.status).toBe('done');
  });

  it('waits for the renderer, with its next try and no return, when it cannot be reached', async () => {
    await boot([0]);
    jest
      .spyOn(flow.app.app.get(RendererClient), 'openCheckBrowser')
      .mockRejectedValue(new RendererUnavailable('connection refused'));
    await start();

    const run = (await runOf())!;
    expect([run.status, run.currentStep, run.attemptsChecks]).toEqual(['waiting', 'checks', 0]);
    const reason = JSON.parse(run.stateReason ?? '{}') as { code: string; message: string };
    expect(reason.code).toBe('DOCKER_UNAVAILABLE');
    expect(reason.message).toContain('the renderer did not answer: connection refused');
    expect(reason.message).toContain('next try at');
    expect(launches).toHaveLength(0);
    expect(released).toBe(0);
  });
});
