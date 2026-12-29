import { chmodSync, existsSync, mkdirSync, readdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import { runtimeForCommand } from '../../integrations/agent-runtime/agent-runtime.registry';
import { cleanFileName } from '../../core/files/clean-file-name';
import { BRIEF_FOLDERS, BRIEF_MOUNT, briefFolderPath, epicFolderPath } from '../../core/files/brief-folders';
import type { SandboxMount } from '../../core/files/sandbox-mount';
import type { AgentRuntime, AgentTools } from '../../integrations/agent-runtime/agent-runtime';
import { sessionGroup } from '../../history/accounts/session-group';

/** Brief files for a chat. A code reviewer mounts its own directory, and so does the backlog planner, whose turns read its task and decision files. */
export function reviewBriefMount(statePath: string, step: string): SandboxMount | null {
  if (!sessionGroup(step) && !step.startsWith('code-review-') && step !== 'backlog-plan') {
    return null;
  }
  return { hostPath: briefDir(statePath), containerPath: BRIEF_MOUNT, readonly: true };
}

/**
 * The host folder of a chat's brief files, mounted read only at `/work/brief`. It holds an empty `attachments`
 * and `images` folder, so the run's files can be mounted inside the read-only brief: Docker cannot make a mount point there.
 */
function briefDir(statePath: string): string {
  const dir = join(statePath, 'briefs');
  for (const folder of BRIEF_FOLDERS) {
    mkdirSync(join(dir, folder), { recursive: true });
  }
  chmodSync(dir, 0o755);
  return dir;
}

/** The brief mounts of a launch: the ones its files need, and the review one, each container path once. */
export function briefMounts(statePath: string, step: string, delivered: SandboxMount[]): SandboxMount[] {
  const review = reviewBriefMount(statePath, step);
  const all = review ? [...delivered, review] : delivered;
  return all.filter((mount, index) => all.findIndex((other) => other.containerPath === mount.containerPath) === index);
}

function briefFolderMount(containerPath: string, hostPath: string): SandboxMount | null {
  const files = existsSync(hostPath) ? readdirSync(hostPath) : [];
  return files.length > 0 ? { hostPath, containerPath, readonly: true } : null;
}

/** The run's files, read only, nested in `/work/brief`. A run without files has no such mount. */
export function attachmentsMount(hostPath: string): SandboxMount | null {
  return briefFolderMount(briefFolderPath('attachments'), hostPath);
}

/** The run's pictures, read only, nested in `/work/brief`. A run without pictures has no such mount. */
export function imagesMount(hostPath: string): SandboxMount | null {
  return briefFolderMount(briefFolderPath('images'), hostPath);
}

/** The host folders of the files of an epic above a run. */
interface EpicFolders {
  key: string;
  attachments: string;
  images: string;
}

/**
 * The files of the epics above a run, nearest first, read only, nested in `/work/brief/epics/<key>`. An epic folder
 * without files has no mount. Each mount gets an empty mount point in the brief folder, as the run's own files do.
 */
export function epicBriefMounts(statePath: string, epics: readonly EpicFolders[]): SandboxMount[] {
  const mounts: SandboxMount[] = [];
  for (const epic of epics) {
    for (const folder of BRIEF_FOLDERS) {
      const mount = briefFolderMount(epicFolderPath(epic.key, folder), epic[folder]);
      if (mount) {
        mkdirSync(join(statePath, 'briefs', 'epics', epic.key, folder), { recursive: true });
        mounts.push(mount);
      }
    }
  }
  return mounts;
}

/** Linux rejects one argv string longer than MAX_ARG_STRLEN (128KiB). */
const ARG_BYTE_LIMIT = 100_000;

export function spillPrompt(prompt: string, statePath: string, step: string): { text: string; mounts: SandboxMount[] } {
  if (Buffer.byteLength(prompt) <= ARG_BYTE_LIMIT) {
    return { text: prompt, mounts: [] };
  }
  const name = briefName(step);
  const dir = briefDir(statePath);
  const file = join(dir, name);
  writeFileSync(file, prompt);
  chmodSync(file, 0o644);
  return {
    text: [
      `Read ${BRIEF_MOUNT}/${name} and follow that assignment exactly.`,
      'That file is the whole brief. Do not ask for it again.',
    ].join('\n'),
    mounts: [{ hostPath: dir, containerPath: BRIEF_MOUNT, readonly: true }],
  };
}

/**
 * The agent's instructions for one launch. A runtime that takes them as a file gets one in the brief folder, read only,
 * and its path; any other gets them at the head of the message. `repeat` also puts them at the head of the message of a
 * launch that has the file: its chat keeps the instructions it was opened with, and those are not these.
 */
export function deliverInstructions(
  instructions: string | undefined,
  prompt: string,
  runtime: AgentRuntime,
  statePath: string,
  step: string,
  repeat = false,
): { prompt: string; instructionsFile?: string; mounts: SandboxMount[] } {
  if (!instructions) {
    return { prompt, mounts: [] };
  }
  const name = `instructions/${briefName(step)}`;
  const instructionsFile = `${BRIEF_MOUNT}/${name}`;
  const headed = `${instructions}\n\n${prompt}`;
  if (runtime.instructionsArgs(instructionsFile).length === 0) {
    return { prompt: headed, mounts: [] };
  }
  const dir = briefDir(statePath);
  const file = join(dir, name);
  mkdirSync(join(dir, 'instructions'), { recursive: true });
  chmodSync(join(dir, 'instructions'), 0o755);
  writeFileSync(file, instructions);
  chmodSync(file, 0o644);
  return {
    prompt: repeat ? headed : prompt,
    instructionsFile,
    mounts: [{ hostPath: dir, containerPath: BRIEF_MOUNT, readonly: true }],
  };
}

function briefName(step: string): string {
  return `${cleanFileName(step, 'brief')}.md`;
}

export function buildAgentArgs(
  command: string,
  input: {
    model: string;
    prompt: string;
    mounts: SandboxMount[];
    resumeChatId: string | null;
    mode?: string;
    tools: AgentTools;
  },
): string[] {
  return runtimeForCommand(command).printArgs(input);
}

/** A read-only plan or ask run mounts the work tree read-only, so the agent cannot edit it. */
export function readOnlyTree(runtime: AgentRuntime, mode: string | undefined): boolean {
  return runtime.mountsTreeReadOnly(mode);
}

/** The mounts a launch gives its agent: on a read-only tree every mount is read-only but a scratch copy, which the agent may write. */
export function launchMounts(mounts: SandboxMount[], readOnly: boolean): SandboxMount[] {
  return readOnly ? mounts.map((mount) => (mount.scratch ? mount : { ...mount, readonly: true })) : mounts;
}
