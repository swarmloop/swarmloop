import { ServicesFailed } from '../../../environment/services/failed';
import type { ProjectServices, ServicesScope } from '../../../environment/services/with-services';
import type { ProjectLaunch } from '../../../sandbox/launch/launch';
import { SANDBOX_CPU_SHARES } from '../../../sandbox/launch/launch';
import type { ModelStepContext } from '../../agent-step';
import { WorkPeaks } from '../../../history/visits/work-peaks';
import { withStepServices } from './services-launch';

type Launch = Parameters<ModelStepContext['launch']>[0];
type AgentServicesInput = Parameters<ProjectServices['withAgentServices']>[0];

const SERVICES = { compose: 'compose.yaml', use: { db: {} } };
const WORKTREE = '/runs/k/shop';
const SCOPE: ServicesScope = {
  start: 'k/implement/services',
  addresses: ['10.0.0.2'],
  launch: {
    network: 'swarmloop-services-k-implement-1',
    hosts: ['db', '10.0.0.2'],
    env: [{ name: 'SWARMLOOP_SERVICES_URL', value: 'http://10.0.0.2:9223' }],
    volumes: [],
  },
};
const PROJECT = { image: 'img', cliVolume: 'cli', path: '/usr/bin', certFile: false, caches: [] } as ProjectLaunch;

/** A step context whose launch records what it was given and whether the services were still up. */
function setup(launched: (input: Launch) => Promise<unknown> = () => Promise.resolve({ resultValue: 'done' })) {
  const launches: { input: Launch; up: boolean }[] = [];
  let up = false;
  const started: AgentServicesInput[] = [];
  const ctx = {
    opened: { run: { key: 'k', projects: 'billing-api' }, attemptId: 'attempt-1' },
    peaks: new WorkPeaks(),
    launch: (input: Launch) => {
      launches.push({ input, up });
      return launched(input);
    },
  } as unknown as ModelStepContext;
  const services = {
    withAgentServices: async (
      input: AgentServicesInput,
      use: (scope: ServicesScope | undefined) => Promise<unknown>,
    ) => {
      started.push(input);
      up = true;
      try {
        return await use(SCOPE);
      } finally {
        up = false;
      }
    },
  } as unknown as Pick<ProjectServices, 'withAgentServices'>;
  const sandbox = { memoryCap: () => Promise.resolve(4096) };
  const at = {
    step: 'implement' as const,
    runtime: 'claude' as const,
    workplace: { services: SERVICES, servicesWorktree: WORKTREE, heads: new Map([[WORKTREE, 'abc123']]) },
  };
  const launch: Launch = { prompt: 'P', mounts: [], project: PROJECT, projectFor: () => Promise.resolve(PROJECT) };
  return { ctx, services, sandbox, at, launch, launches, started, isUp: () => up };
}

describe('withStepServices', () => {
  it('launches the agent with the services network and env, joining the services start for every launch of the call', async () => {
    const { ctx, services, sandbox, at, launch, launches, started } = setup();
    const result = await withStepServices({ services, sandbox }, ctx, at, (inner) => inner.launch(launch));
    expect(result).toEqual({ resultValue: 'done' });
    expect(launches).toHaveLength(1);
    const { input, up } = launches[0];
    expect(up).toBe(true);
    expect(input.heldStart).toBe('k/implement/services');
    expect(input.project?.services).toEqual(SCOPE.launch);
    expect(input.project?.image).toBe('img');
    expect(started).toEqual([
      expect.objectContaining({
        key: 'k',
        step: 'implement',
        projects: 'billing-api',
        attemptId: 'attempt-1',
        services: SERVICES,
        repo: { path: WORKTREE, commit: 'abc123' },
        served: { cpuSlice: null, cpuShares: SANDBOX_CPU_SHARES, memoryCapBytes: 4096 },
        runtime: 'claude',
      }),
    ]);
  });

  it("gives the services the step's peaks, so what they used is kept under their keys", async () => {
    const { ctx, services, sandbox, at, launch, started } = setup();
    await withStepServices({ services, sandbox }, ctx, at, (inner) => inner.launch(launch));
    expect(started[0].peaks).toBe(ctx.peaks);
  });

  it('gives the work inside the services the start they hold, so a rerun of the checks joins it', async () => {
    const { ctx, services, sandbox, at } = setup();
    expect(ctx.heldStart).toBeUndefined();
    let inside: string | undefined;
    await withStepServices({ services, sandbox }, ctx, at, async (inner) => {
      inside = inner.heldStart;
    });
    expect(inside).toBe('k/implement/services');
  });

  it('keeps one start of the services for every launch of the visit, a follow-up too', async () => {
    const { ctx, services, sandbox, at, launch, launches, started } = setup();
    await withStepServices({ services, sandbox }, ctx, at, async (inner) => {
      await inner.launch(launch);
      await inner.launch({ ...launch, prompt: 'the checks are still red', project: { ...PROJECT, image: 'again' } });
    });
    expect(started).toHaveLength(1);
    expect(launches.map((one) => one.up)).toEqual([true, true]);
    expect(launches.map((one) => one.input.heldStart)).toEqual(['k/implement/services', 'k/implement/services']);
    expect(launches[1].input.project).toEqual({ ...PROJECT, image: 'again', services: SCOPE.launch });
  });

  it('keeps the services on the launch another runtime is prepared with', async () => {
    const { ctx, services, sandbox, at, launch, launches } = setup();
    await withStepServices({ services, sandbox }, ctx, at, (inner) => inner.launch(launch));
    const moved = await launches[0].input.projectFor?.('codex');
    expect(moved?.services).toEqual(SCOPE.launch);
  });

  it('ends the services when the work ends, and when it fails', async () => {
    const done = setup();
    await withStepServices({ services: done.services, sandbox: done.sandbox }, done.ctx, done.at, (inner) =>
      inner.launch(done.launch),
    );
    expect(done.isUp()).toBe(false);
    const failed = setup(() => Promise.reject(new Error('the agent died')));
    await expect(
      withStepServices({ services: failed.services, sandbox: failed.sandbox }, failed.ctx, failed.at, (inner) =>
        inner.launch(failed.launch),
      ),
    ).rejects.toThrow('the agent died');
    expect(failed.isUp()).toBe(false);
  });

  it('fails with the message of a service that does not start, and launches no agent', async () => {
    const { ctx, sandbox, at, launch, launches } = setup();
    const services = {
      withAgentServices: () => Promise.reject(new ServicesFailed('service db did not start:\nport 5432 in use')),
    };
    await expect(withStepServices({ services, sandbox }, ctx, at, (inner) => inner.launch(launch))).rejects.toThrow(
      'service db did not start:\nport 5432 in use',
    );
    expect(launches).toEqual([]);
  });

  it('tells where a step has no recorded head for the worktree of its services', async () => {
    const { ctx, services, sandbox, at, launch, launches } = setup();
    const without = { ...at, workplace: { ...at.workplace, heads: new Map<string, string>() } };
    await expect(
      withStepServices({ services, sandbox }, ctx, without, (inner) => inner.launch(launch)),
    ).rejects.toThrow(WORKTREE);
    expect(launches).toEqual([]);
  });

  it('shows the wait of the start in the live log and has the run store it, then clears it when the start is over', async () => {
    const { ctx, sandbox, at, launch } = setup();
    const logged: string[] = [];
    const live = { changed: () => undefined, log: (line: { body: string }) => logged.push(line.body) };
    const waits: string[] = [];
    const startWaits = {
      register: (key: string) => waits.push(`register ${key}`),
      changed: (key: string) => {
        waits.push(`changed ${key}`);
        return Promise.resolve();
      },
    };
    const services = {
      withAgentServices: (input: AgentServicesInput, use: (scope: ServicesScope | undefined) => Promise<unknown>) => {
        input.onWait('Waiting for a free agent place.');
        waits.push('admitted');
        return use(SCOPE);
      },
    } as unknown as Pick<ProjectServices, 'withAgentServices'>;
    await withStepServices({ services, sandbox, live: live as never, startWaits }, ctx, at, (inner) =>
      inner.launch(launch),
    );
    expect(logged).toEqual(['Waiting for a free agent place.\n']);
    expect(waits).toEqual(['register k', 'changed k', 'admitted', 'changed k', 'changed k']);
  });

  it('runs the work with its own context, taking no place, for a step with no services', async () => {
    const { ctx, sandbox, at, launch, launches } = setup();
    const services = {
      withAgentServices: () => Promise.reject(new Error('the services must not be asked')),
    };
    const without = { ...at, workplace: { ...at.workplace, services: undefined } };
    await withStepServices({ services, sandbox }, ctx, without, (inner) => inner.launch(launch));
    expect(launches[0].input).toBe(launch);
    expect(launches[0].input.heldStart).toBeUndefined();
  });
});
