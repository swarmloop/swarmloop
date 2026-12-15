import { chmodSync, existsSync, mkdirSync, readdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import { runtimeForCommand } from '../../integrations/agent-runtime/agent-runtime.registry';
import { cleanFileName } from '../../core/files/clean-file-name';
import { BRIEF_FOLDERS, BRIEF_MOUNT, briefFolderPath, epicFolderPath } from '../../core/files/brief-folders';
import type { SandboxMount } from '../../core/files/sandbox-mount';
import type { AgentTools } from '../../integrations/agent-runtime/agent-runtime';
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

export function briefMounts(statePath: string, step: string, spilled: SandboxMount[]): SandboxMount[] {
  const review = reviewBriefMount(statePath, step);
  if (!review || spilled.some((mount) => mount.containerPath === review.containerPath)) {
    return spilled;
  }
  return [...spilled, review];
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
export function readOnlyTree(runtime: string, mode: string | undefined): boolean {
  return runtime === 'codex' && (mode === 'plan' || mode === 'ask');
}
