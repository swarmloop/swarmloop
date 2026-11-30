import { lstatSync, readFileSync, realpathSync } from 'fs';
import { join, sep } from 'path';
import type { SandboxMount } from '../../../core/files/sandbox-mount';
import { runtimeFor } from '../../../integrations/agent-runtime/agent-runtime.registry';
import { fromSwarmloop, SWARMLOOP_FILE } from '../../../environment/project/config';
import type { ScreensConfig } from '../../../environment/image/manifest-types';
import { touchedPages } from '../screens/touched-pages';
import { mountLabel } from '../prompts/skill-prompt';

const RULE_FILE = 'AGENTS.md';
const MAX_BYTES = 32 * 1024;

function readRules(mount: SandboxMount, name: string): string | null {
  let bytes: Buffer;
  try {
    const file = join(mount.hostPath, name);
    // A symlink in a cloned repository could point at a host file the sandbox never sees.
    // The design file may sit in a folder, and a folder can be a symlink out of the mount.
    if (!lstatSync(file).isFile() || !realpathSync(file).startsWith(`${realpathSync(mount.hostPath)}${sep}`)) {
      return null;
    }
    bytes = readFileSync(file);
  } catch {
    return null;
  }
  const text = bytes.subarray(0, MAX_BYTES).toString('utf8').trimEnd();
  if (!text.trim()) {
    return null;
  }
  return bytes.length > MAX_BYTES
    ? `${text}\nThis file was cut at 32 KiB. The full file is ${mount.containerPath}/${name}.`
    : text;
}

/** The design rules of the mount, when its committed manifest names screens. An unreadable or invalid manifest gives none. */
function designRules(
  mount: SandboxMount,
  files: string[] | undefined,
): { path: string; screens: ScreensConfig } | null {
  try {
    const manifest = readFileSync(join(mount.hostPath, SWARMLOOP_FILE), 'utf8');
    const { screens, design } = fromSwarmloop(manifest);
    if (!screens || !design || (files && touchedPages(screens, files).length === 0)) {
      return null;
    }
    return { path: design.rules, screens };
  } catch {
    return null;
  }
}

/** The files of one repository. With several repositories a diff names each file as `<repository>/<path>`. */
function ownFiles(files: string[] | undefined, label: string, prefixed: boolean): string[] | undefined {
  if (!files || !prefixed) {
    return files;
  }
  return files.filter((file) => file.startsWith(`${label}/`)).map((file) => file.slice(label.length + 1));
}

/**
 * The `AGENTS.md` of each mounted repository, one section each, and after it the design rules of a repository that
 * names screens: always when no `files` are given, else when a file touches one of its pages. The CLI loads the file
 * of the working directory (the first mount) by itself when its runtime says so, and a chat that already got the
 * sections gets none again.
 */
export function projectRules(
  names: string[],
  mounts: SandboxMount[],
  runtime: string,
  received: boolean,
  files?: string[],
): { heading: string; body: string }[] {
  if (received) {
    return [];
  }
  const loadedByCli = runtimeFor(runtime).ownRuleFiles().includes(RULE_FILE);
  return mounts.flatMap((mount, index) => {
    const entries: { heading: string; body: string }[] = [];
    const rules = index === 0 && loadedByCli ? null : readRules(mount, RULE_FILE);
    if (rules !== null) {
      entries.push({ heading: `Project rules (${mountLabel(names, mount, index)})`, body: rules });
    }
    const design = designRules(mount, ownFiles(files, mountLabel(names, mount, index), mounts.length > 1));
    const designBody = design ? readRules(mount, design.path) : null;
    if (design && designBody !== null) {
      entries.push({ heading: `Design rules (${design.path})`, body: designBody });
    }
    return entries;
  });
}
