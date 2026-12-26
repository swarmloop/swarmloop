import type { Effort } from '../../contract/steps/effort';
import { RUN_LOGS_PATH } from '../../core/output/run-logs';
import type { AgentPrintInput, AgentRuntime } from '../../integrations/agent-runtime/agent-runtime';

/**
 * The CLI arguments of one launch, composed in one place: the brief directory when the launch has briefs, the run's log
 * directory, the file of the agent's instructions when the launch has one, the runtime's print arguments, and then the effort when one is given.
 */
export function cliArgs(
  runtime: AgentRuntime,
  input: AgentPrintInput,
  options: { briefs: boolean; effort?: Effort },
): { args: string[]; unsetEnv: string[] } {
  const args = [
    ...(options.briefs ? runtime.briefArgs() : []),
    ...runtime.readDirArgs(RUN_LOGS_PATH),
    ...(input.instructionsFile ? runtime.instructionsArgs(input.instructionsFile) : []),
    ...runtime.printArgs(input),
  ];
  if (!options.effort) {
    return { args, unsetEnv: [] };
  }
  const { args: withEffort, unsetEnv } = runtime.withEffort({ model: input.model, args, unsetEnv: [] }, options.effort);
  return { args: withEffort, unsetEnv };
}
