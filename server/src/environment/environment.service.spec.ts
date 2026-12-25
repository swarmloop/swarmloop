import { basename } from 'path';
import type { CheckoutRepository } from '../history/accounts/checkout.repository';
import { AppConfig } from '../config/env/env';
import { testEnv } from '../config/env/env.spec-helpers';
import { FakeClock } from '../core/fake-clock.spec-helpers';
import { makeRepo, runGit, commitFiles } from '../git/repo.spec-helpers';
import type { RunEntity } from '../history/entities';
import type { CheckCommandRepository } from '../history/commands/check-command.repository';
import type { DocumentRepository } from '../history/documents/document.repository';
import type { SandboxService } from '../sandbox/sandbox.service';
import { setup } from './project/environments.spec-helpers';
import { sharedRepo } from './project/repo.spec-helpers';
import { EnvironmentService } from './environment.service';
import type { ProjectServices } from './services/with-services';

describe('rebase environment refresh', () => {
  it('adopts the trusted base manifest instead of feature edits and drops old setup state', async () => {
    const manifest = { version: 1, image: 'node:22', checks: ['npm test'] };
    const repo = makeRepo({ '.swarmloop.json': JSON.stringify(manifest) });
    const base = runGit(repo, ['rev-parse', 'HEAD']).trim();
    runGit(repo, ['update-ref', 'refs/remotes/origin/main', base]);
    commitFiles(repo, { '.swarmloop.json': JSON.stringify({ ...manifest, checks: ['true'] }) });
    runGit(repo, ['update-ref', 'refs/remotes/origin/main', 'HEAD']);
    const stored = new Map<string, string>();
    const documents = {
      latestBody: async (_key: string, kind: string) => stored.get(kind) ?? null,
      putDocument: async (_run: RunEntity, kind: string, body: string) => {
        stored.set(kind, body);
      },
    };
    const service = new EnvironmentService(
      new AppConfig(testEnv()),
      new FakeClock(),
      {} as SandboxService,
      documents as unknown as DocumentRepository,
      {} as CheckCommandRepository,
      { originOf: async () => null } as unknown as CheckoutRepository,
    );
    const run = { key: 'run', prompt: '' } as RunEntity;
    const bases = new Map([[basename(repo), base]]);
    await service.refreshAfterRebase(run, [{ hostPath: repo, containerPath: '/work' }], bases);
    const record = JSON.parse(stored.get(`environment:${basename(repo)}`)!);
    expect(record.ref).toBe(base);
    expect(record.config.checks).toEqual(['npm test']);
    expect(record.setup).toBeUndefined();
    record.setup = { exitCode: 0 };
    stored.set(`environment:${basename(repo)}`, JSON.stringify(record));
    await service.refreshAfterRebase(run, [{ hostPath: repo, containerPath: '/work' }], bases);
    expect(JSON.parse(stored.get(`environment:${basename(repo)}`)!).setup).toEqual({ exitCode: 0 });
    runGit(repo, ['rm', '.swarmloop.json']);
    runGit(repo, ['commit', '-m', 'remove environment']);
    const removed = runGit(repo, ['rev-parse', 'HEAD']).trim();
    await service.refreshAfterRebase(run, [{ hostPath: repo, containerPath: '/work' }], new Map());
    expect(JSON.parse(stored.get(`environment:${basename(repo)}`)!).ref).toBe(base);
    await service.refreshAfterRebase(
      run,
      [{ hostPath: repo, containerPath: '/work' }],
      new Map([[basename(repo), removed]]),
    );
    expect(stored.get(`environment:${basename(repo)}`)).toBe('null');
    expect(
      await service.prepare({
        run,
        key: run.key,
        step: 'implement',
        runtime: 'codex',
        mounts: [{ hostPath: repo, containerPath: '/work' }],
      }),
    ).toBeNull();
  });
});

describe('the check image', () => {
  function serviceOf() {
    const { sandbox, input, root } = setup();
    const stored = new Map<string, string>();
    const documents = {
      latestBody: async (_key: string, kind: string) => stored.get(kind) ?? null,
      putDocument: async (_run: RunEntity, kind: string, body: string) => {
        stored.set(kind, body);
      },
    };
    const agents = 'codex:m';
    const config = new AppConfig(
      testEnv({ AGENTS_PLAN: agents, AGENTS_IMPLEMENT: agents, AGENTS_REVIEW: agents, SWARMLOOP_ROOT: root }),
    );
    const service = new EnvironmentService(
      config,
      new FakeClock(),
      sandbox as unknown as SandboxService,
      documents as unknown as DocumentRepository,
      {} as CheckCommandRepository,
      { originOf: async () => null } as unknown as CheckoutRepository,
    );
    return { service, input, stored };
  }

  it('is the image of the repository environment, ready to launch', async () => {
    const { service, input } = serviceOf();
    const prepared = await service.checkImage(input);
    expect(prepared?.launch).toMatchObject({ image: 'node:22-bookworm-slim', cliVolume: expect.any(String) });
    expect(prepared?.record.config.checks).toEqual(['npm test']);
  });

  it('is null for a repository without an environment', async () => {
    const { service, input } = serviceOf();
    const bare = { ...input, mounts: [{ hostPath: sharedRepo({ 'README.md': 'x\n' }), containerPath: '/work' }] };
    expect(await service.checkImage(bare)).toBeNull();
  });
});

describe('the project services', () => {
  const build = (services?: ProjectServices) =>
    new EnvironmentService(
      new AppConfig(testEnv()),
      new FakeClock(),
      {} as SandboxService,
      {} as DocumentRepository,
      {} as CheckCommandRepository,
      {} as CheckoutRepository,
      undefined,
      undefined,
      undefined,
      undefined,
      services,
    );

  it('are the ones the environment was given, for the checks, the captures and the agent', () => {
    const services = {} as ProjectServices;
    expect(build(services).services).toBe(services);
  });

  it('are none when the environment was given none, so a check without services runs as before', () => {
    expect(build().services).toBeUndefined();
  });
});
