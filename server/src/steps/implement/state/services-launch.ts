import { SwarmloopError } from '../../../core/errors/swarmloop-error';
import type { ServicesConfig } from '../../../environment/project/types';
import type { ProjectServices, ServicesScope } from '../../../environment/services/with-services';
import type { RuntimeName } from '../../../integrations/agent-runtime/runtime-name';
import type { LiveHub } from '../../../live/live.hub';
import { SERVER_PAUSE_NOTE } from '../../../contract/states/server-pause';
import { SANDBOX_CPU_SHARES } from '../../../sandbox/launch/launch';
import type { SandboxService } from '../../../sandbox/sandbox.service';
import type { StepName } from '../../../contract/steps/steps';
import type { ModelStepContext } from '../../agent-step';
import { withServicesOn } from '../../shared/agent-start/agent-environment';
import type { StartWaits } from '../../shared/agent-start/start-waits';

interface ServicesLaunchDeps {
  services?: Pick<ProjectServices, 'withAgentServices'>;
  sandbox: Pick<SandboxService, 'memoryCap'>;
  live?: Pick<LiveHub, 'changed' | 'log'>;
  /** The writer of what a start waits for, so the wait for the place is stored in the run's state. */
  startWaits?: Pick<StartWaits, 'register' | 'changed'>;
}

/** What the agent of a step knows of the services that run beside it. */
interface ServicesAt {
  step: StepName;
  runtime: RuntimeName;
  /** What the step's workplace says of its services: their config, the worktree they read and the heads of every worktree. */
  workplace: { services?: ServicesConfig; servicesWorktree?: string; heads: Map<string, string> };
}

/**
 * Runs the agent work of a step beside the project's services. The step takes one start for the agent and its services,
 * and every launch of `use` gets a context whose launches carry the services and join that start; the services end
 * when `use` ends, also when it fails. A step without services runs `use` with its own context.
 */
export async function withStepServices<T>(
  deps: ServicesLaunchDeps,
  ctx: ModelStepContext,
  at: ServicesAt,
  use: (inner: ModelStepContext) => Promise<T>,
): Promise<T> {
  const { services, servicesWorktree: worktree, heads } = at.workplace;
  if (!services || !worktree || !deps.services) {
    return use(ctx);
  }
  const commit = heads.get(worktree);
  if (!commit) {
    throw new SwarmloopError(`The services of this step need the head of ${worktree}, which the step did not record.`);
  }
  const { key } = ctx.opened.run;
  const { startWaits } = deps;
  const waits = (body: string): void => {
    deps.live?.changed({ kind: 'agent', key, step: at.step });
    deps.live?.log({ key, step: at.step, body: `${body}\n` });
    void startWaits?.changed(key);
  };
  startWaits?.register(key);
  try {
    return await deps.services.withAgentServices(
      {
        key,
        step: at.step,
        projects: ctx.opened.run.projects ?? '',
        peaks: ctx.peaks,
        attemptId: ctx.opened.attemptId,
        services,
        repo: { path: worktree, commit },
        served: { cpuSlice: null, cpuShares: SANDBOX_CPU_SHARES, memoryCapBytes: await deps.sandbox.memoryCap() },
        runtime: at.runtime,
        onPaused: () => waits(SERVER_PAUSE_NOTE),
        onWait: waits,
      },
      async (scope) => {
        await startWaits?.changed(key);
        return use(
          scope ? { ...ctx, heldStart: scope.start, launch: (launch) => ctx.launch(held(launch, scope)) } : ctx,
        );
      },
    );
  } finally {
    await startWaits?.changed(key);
  }
}

type Launch = Parameters<ModelStepContext['launch']>[0];

/** A launch of the step's agent with the services on its project, joining the start the step already holds. */
function held(launch: Launch, scope: ServicesScope): Launch {
  return { ...launch, ...withServicesOn(launch, scope), heldStart: scope.start };
}
