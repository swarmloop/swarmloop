import { join } from 'path';
import type { AppConfig } from '../../config/env/env';
import { resolveRepoRoot } from '../../config/env/repo-root';
import type { LiveHub } from '../../live/live.hub';
import type { AgentRuntime, AgentTools } from '../../integrations/agent-runtime/agent-runtime';
import type { SandboxMount } from '../../core/files/sandbox-mount';
import { prepareRunTmp, runTmpDir } from '../../sandbox/mounts/run-tmp';
import { agentStateDir, prepareStateDir, writeHomeFiles, sandboxUserId } from '../../sandbox/launch/launch';
import type { AgentRunInput as BaseAgentRunInput } from '../run/input';
import { attachmentsDir, imagesDir } from '../../history/files/run-paths';
import { sessionHome } from '../../history/accounts/session-group';
import { runLogMount } from '../../core/output/run-logs';
import { attachmentsMount, briefMounts, deliverInstructions, epicBriefMounts, imagesMount, spillPrompt } from './args';
import { cliArgs } from './cli-args';
import { chatHoldsInstructions, recordChatInstructions } from './chat-instructions';
import { copySkillBriefs, SKILLS_DIR } from './skill-briefs';

/** What one launch needs before it is spawned. */
interface Launch {
  userId: ReturnType<typeof sandboxUserId>;
  statePath: string;
  args: string[];
  /** Env names the container gets empty, so an inherited value never reaches the CLI. */
  unsetEnv: string[];
  /** The launch's own mounts: its briefs and this run's read-only log folder. */
  mounts: SandboxMount[];
}

type LaunchInput = BaseAgentRunInput & { tools: AgentTools };

/** Everything one agent launch needs before it is spawned: its state directory, and prompt delivery. */
export class AgentLaunchPrep {
  constructor(
    private readonly config: AppConfig,
    private readonly live?: LiveHub,
  ) {}

  /**
   * The /tmp of a project container: the folder of the chat it continues, kept when the launch resumes a chat id
   * and emptied when it starts a new chat. Empty for a container that runs no project command.
   */
  async runTmp(input: LaunchInput): Promise<{ tmp?: SandboxMount }> {
    if (!input.project) {
      return {};
    }
    const root = resolveRepoRoot(this.config.env.SWARMLOOP_ROOT, __dirname);
    const path = runTmpDir(root, input.chatKey ?? input.runKey, sessionHome(input.step));
    return { tmp: await prepareRunTmp(path, sandboxUserId(), !input.resumeChatId) };
  }

  /**
   * True when a launch resumes a chat that was opened with other instructions, on a runtime whose chat keeps the
   * first ones: the launch's own go at the head of its message. A launch that opens a chat notes its instructions.
   */
  private repeatsInstructions(input: LaunchInput, runtime: AgentRuntime, statePath: string): boolean {
    if (!input.instructions || !runtime.keepsFirstInstructions) {
      return false;
    }
    if (!input.resumeChatId) {
      recordChatInstructions(statePath, input.instructions);
      return false;
    }
    return !chatHoldsInstructions(statePath, input.instructions);
  }

  /** Prepares the state directory, chat mode, prompt delivery, and arguments for one launch. */
  prepare(input: LaunchInput, runtime: AgentRuntime, resumed: boolean): Launch {
    const userId = sandboxUserId();
    const root = resolveRepoRoot(this.config.env.SWARMLOOP_ROOT, __dirname);
    const statePath = agentStateDir(root, input.chatKey ?? input.runKey, sessionHome(input.step));
    prepareStateDir(statePath, userId);
    writeHomeFiles(runtime.homeFiles(), statePath, userId);
    if (input.resumeChatId) {
      runtime.beforeResume(statePath, input.resumeChatId, input.mode);
    }
    const instructed = deliverInstructions(
      input.instructions,
      input.prompt,
      runtime,
      statePath,
      input.step,
      this.repeatsInstructions(input, runtime, statePath),
    );
    const delivered = spillPrompt(instructed.prompt, statePath, input.step);
    const briefs = briefMounts(statePath, input.step, [...instructed.mounts, ...delivered.mounts]);
    if (briefs.length > 0) {
      copySkillBriefs(SKILLS_DIR, join(statePath, 'briefs'));
    }
    const { args, unsetEnv } = cliArgs(
      runtime,
      { ...input, prompt: delivered.text, instructionsFile: instructed.instructionsFile },
      { briefs: briefs.length > 0, effort: input.effort },
    );
    if (!resumed) {
      this.live?.log({
        key: input.runKey,
        step: input.liveStep ?? input.step,
        at: 0,
        text: '',
        samples: [],
        usage: { tokensIn: 0, tokensOut: 0, usd: 0 },
      });
    }
    const files = attachmentsMount(attachmentsDir(this.config, input.runKey));
    const images = imagesMount(imagesDir(this.config, input.runKey));
    const epics = epicBriefMounts(
      statePath,
      (input.epicKeys ?? []).map((key) => ({
        key,
        attachments: attachmentsDir(this.config, key),
        images: imagesDir(this.config, key),
      })),
    );
    const mounts = [
      ...briefs,
      ...(files ? [files] : []),
      ...(images ? [images] : []),
      ...epics,
      runLogMount(root, input.runKey),
    ];
    return { userId, statePath, args, unsetEnv, mounts };
  }
}
