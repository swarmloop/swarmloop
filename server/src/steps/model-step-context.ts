import type { ResultDefinition } from '../agent-result/result-definition';
import type { SampleDraft } from '../history/visits/visit';
import type { WorkPeaks } from '../history/visits/work-peaks';
import type { SandboxMount } from '../core/files/sandbox-mount';
import type { RuntimeName } from '../integrations/agent-runtime/runtime-name';
import type { ManifestHosts, ProjectLaunch } from '../sandbox/launch/launch';
import type { RunEntity } from '../history/entities';
import type { OpenedStep } from './step-run';
import type { StepContext } from './step-core';
import type { CallContextHints } from './shared/agent-start/agent-launch-request';
import type { LaunchResult } from './shared/visits/result-exchange';

export interface ModelStepContext {
  opened: OpenedStep;
  /** The run as the latest launch read of the person's settings sees it: its `agents` are the current lists. */
  readonly current: RunEntity;
  workspace: string;
  /** Where the samples of other containers of the step go: the visit shows them next to the agent's. */
  samples: SampleDraft[];
  /** The start the step already holds in the room for its agent and services, which what runs inside it joins. */
  heldStart?: string;
  /** Where the peaks of those containers go by their kept keys, beside the agent's own. */
  peaks: WorkPeaks;
  reread: StepContext['reread'];
  write: StepContext['write'];
  activity: StepContext['activity'];
  launch: (input: {
    prompt: string;
    mounts: SandboxMount[];
    allowHosts?: string[];
    manifestHosts?: ManifestHosts;
    label?: string;
    continuePrompt?: string;
    /** The full prompt, for the fresh chat that starts when the CLI no longer has the stored one. */
    freshPrompt?: string;
    resume?: boolean;
    /** Set on a launch that may carry what the starter tells a subtask; `continued` is true when it goes on in an existing chat. */
    briefing?: { continued: boolean };
    project?: ProjectLaunch;
    /** The full prompt for a new chat on the given runtime, when the launch moves to another agent after a provider limit. */
    briefFor?: (runtime: RuntimeName) => string;
    /** The role's skill and the project's rules for the runtime that runs the launch: the agent's instructions, which the prompts do not repeat. */
    instructionsFor?: (runtime: RuntimeName) => string;
    /** The project launch for the runtime of another agent, when the launch moves to one after a provider limit. */
    projectFor?: (runtime: RuntimeName) => Promise<ProjectLaunch | undefined>;
    /** The id of the start the step already holds for this call and its services: every launch of the call, relaunches and failover included, joins it. */
    heldStart?: string;
    /** The result block the answer must end with. The launch returns its validated object as `resultValue`. */
    result?: ResultDefinition;
    /** Checks the validated object. Each message goes back to the agent in the follow-up. */
    check?: (value: unknown) => string[] | Promise<string[]>;
    /** What the log records of the call beyond the request. */
    call?: CallContextHints;
  }) => Promise<LaunchResult>;
}
