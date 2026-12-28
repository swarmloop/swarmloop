import type { SandboxMount } from '../../core/files/sandbox-mount';
import type { Clock } from '../../core/clock';
import type { DocumentRepository } from '../../history/documents/document.repository';
import { git } from '../../git/git';
import { captureTree } from '../../git/worktree-tree';
import { checksImageId } from './fingerprint';
import { checkRun } from '../project/config';
import type { CheckEntry, ServicesConfig } from '../image/manifest-types';
import type { CheckedRepo, EnvironmentInput, PreparedEnvironment } from '../project/types';

/** One document per repository: the last pass of each of its commands, by command text. */
export const COMMAND_PASSES = 'command_passes';

/** The services a command runs beside this visit: their config and the git object of the compose file at the visit's tree. Null when the repository names none. */
type PassServices = { config: ServicesConfig; compose: string } | null;

/** What one command passed on: the tree its visit started on and everything else that could change its answer, its services included. */
export interface CommandPass {
  tree: string;
  generation: number | undefined;
  imageId: string;
  check: CheckEntry;
  setup: string | undefined;
  hosts: unknown;
  /** Absent in a pass stored before services joined the comparison: such a pass never counts. */
  services?: PassServices;
  at: string;
}

/** What a checks visit of one repository starts on. */
export interface VisitStart {
  tree: string;
  imageId: string;
  services: PassServices;
}

interface PassDeps {
  clock: Pick<Clock, 'iso'>;
  documents: Pick<DocumentRepository, 'latestBody' | 'putDocument'>;
}

/** The tree, the image id and the services (config and compose file object) this visit starts on. Null when any cannot be read: nothing is then skipped or kept. */
export async function visitStart(
  mount: SandboxMount,
  prepared: PreparedEnvironment,
  docker: (args: string[], timeoutMs?: number) => Promise<string>,
): Promise<VisitStart | null> {
  try {
    const captured = await captureTree(mount.hostPath);
    if (!captured) {
      return null;
    }
    const imageId = await checksImageId(docker, prepared.launch.image);
    return { tree: captured.tree, imageId, services: await servicesAt(mount, captured.tree, prepared) };
  } catch {
    return null;
  }
}

async function servicesAt(mount: SandboxMount, tree: string, prepared: PreparedEnvironment): Promise<PassServices> {
  if (!prepared.services) {
    return null;
  }
  const { config } = prepared.services;
  const compose = await git(['-C', mount.hostPath, 'rev-parse', `${tree}:${config.compose}`]);
  return { config, compose };
}

export async function readPasses(
  documents: Pick<DocumentRepository, 'latestBody'>,
  key: string,
  repo: string,
): Promise<Record<string, CommandPass>> {
  const stored = await documents.latestBody(key, `${COMMAND_PASSES}:${repo}`);
  return stored ? ((JSON.parse(stored) as { commands: Record<string, CommandPass> }).commands ?? {}) : {};
}

function passFor(
  input: Pick<EnvironmentInput, 'run'>,
  prepared: PreparedEnvironment,
  entry: CheckEntry,
  start: VisitStart,
  at: string,
): CommandPass {
  const { record } = prepared;
  return {
    tree: start.tree,
    generation: input.run.generation,
    imageId: start.imageId,
    check: entry,
    setup: record.setup?.command,
    hosts: record.config.hosts,
    services: start.services,
    at,
  };
}

/**
 * Keeps the pass of each command of the repository that ran and exited 0, and drops the pass of one that did not.
 * A command that gave no result keeps what it had. Without a start nothing is kept, but failures still drop their pass.
 */
export async function recordPasses(
  deps: PassDeps,
  input: EnvironmentInput,
  repo: CheckedRepo,
  start: VisitStart | null,
): Promise<void> {
  const { prepared } = repo;
  const name = prepared.record.repo;
  const commands = await readPasses(deps.documents, input.key, name);
  const at = deps.clock.iso();
  for (const [index, row] of repo.rows.entries()) {
    const result = repo.results[index];
    const entry = prepared.record.config.checks.find((item) => checkRun(item) === row.command);
    if (!result || !entry) {
      continue;
    }
    if (result.exitCode === 0 && start) {
      commands[row.command] = passFor(input, prepared, entry, start, at);
    } else {
      delete commands[row.command];
    }
  }
  await deps.documents.putDocument(input.run, `${COMMAND_PASSES}:${name}`, JSON.stringify({ commands }));
}
