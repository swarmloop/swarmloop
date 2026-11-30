import { lstatSync, readFileSync, realpathSync } from 'fs';
import { join, sep } from 'path';
import type { SandboxMount } from '../../../core/files/sandbox-mount';
import { runtimeFor } from '../../../integrations/agent-runtime/agent-runtime.registry';
import { repositoryScreens } from '../screens/repository-screens';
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

/** The files of one repository. With several repositories a diff names each file as `<repository>/<path>`. */
function ownFiles(files: string[] | undefined, label: string, prefixed: boolean): string[] | undefined {
  if (!files || !prefixed) {
    return files;
  }
  return files.filter((file) => file.startsWith(`${label}/`)).map((file) => file.slice(label.length + 1));
}

/** The design rules file of a repository that names screens: where it is and what it says. */
export interface DesignRules {
  path: string;
  body: string;
}

/**
 * The design rules of each mounted repository, in the order of the mounts, or null where there are none: the
 * repository's committed manifest names screens, and either no `files` are given or a file touches one of its pages.
 * An unreadable or invalid manifest gives none.
 */
export async function designRulesOf(
  names: string[],
  mounts: SandboxMount[],
  files?: string[],
): Promise<(DesignRules | null)[]> {
  return Promise.all(
    mounts.map(async (mount, index) => {
      try {
        const environment = (await repositoryScreens(mount.hostPath))?.environment;
        const own = ownFiles(files, mountLabel(names, mount, index), mounts.length > 1);
        if (
          !environment?.screens ||
          !environment.design ||
          (own && touchedPages(environment.screens, own).length === 0)
        ) {
          return null;
        }
        const body = readRules(mount, environment.design.rules);
        return body === null ? null : { path: environment.design.rules, body };
      } catch {
        return null;
      }
    }),
  );
}

/**
 * The `AGENTS.md` of each mounted repository, one section each, and after it the design rules of a repository that
 * has them (see `designRulesOf`). The CLI loads the file of the working directory (the first mount) by itself when its
 * runtime says so, and a chat that already got the sections gets none again.
 */
export function projectRules(
  names: string[],
  mounts: SandboxMount[],
  runtime: string,
  received: boolean,
  design: (DesignRules | null)[] = [],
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
    const own = design[index];
    if (own) {
      entries.push({ heading: `Design rules (${own.path})`, body: own.body });
    }
    return entries;
  });
}
