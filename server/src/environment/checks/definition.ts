import { SwarmloopError } from '../../core/errors/swarmloop-error';
import type { SandboxMount } from '../../core/files/sandbox-mount';
import { captureTree } from '../../git/worktree-tree';
import { readEnvironmentConfig } from '../project/config';
import type { EnvironmentConfig } from '../image/manifest-types';
import type { EnvironmentRecord } from '../project/types';

/** What the image is resolved from: a config and the git revision its Dockerfile and context are read at. */
export interface ImageSource {
  config: EnvironmentConfig;
  ref?: string;
  /** The config the head (the changed files) names, null when they name no environment, and the content tree it was read at. Absent when the head was not read. */
  head?: { config: EnvironmentConfig | null; tree: string };
}

/** The environment definition of the changed files cannot be read, or the project refuses it. */
export class HeadEnvironmentUnreadable extends SwarmloopError {
  constructor(reason: string) {
    super(`the environment definition in the changed files cannot be used: ${reason}`);
    this.name = 'HeadEnvironmentUnreadable';
  }
}

/**
 * The image the checks run in. The head is the worktree's content tree, uncommitted edits included. Only the image, the
 * Dockerfile and its context, and the services come from the head; commands, setup, hosts, network and caches stay the
 * run's own, so the head can never widen what the project is allowed to run or reach. The compose file of the services
 * is read from the check's own tree, so a run that changes it or `services` starts them from its head. A head that
 * names no environment keeps the base's. A base with no environment (`record` null) has none of those to keep: the
 * head's image, setup, caches and services are the source, with no hosts, no network and no checks, and null when the
 * head names no environment either.
 */
export function checksDefinition(
  mount: SandboxMount,
  record: EnvironmentRecord,
  origin: string | null,
): Promise<ImageSource>;
export function checksDefinition(mount: SandboxMount, record: null, origin: string | null): Promise<ImageSource | null>;
export async function checksDefinition(
  mount: SandboxMount,
  record: EnvironmentRecord | null,
  origin: string | null,
): Promise<ImageSource | null> {
  const captured = await captureTree(mount.hostPath);
  if (!captured) {
    return record && { config: record.config, ref: record.ref };
  }
  let head: EnvironmentConfig | null;
  try {
    head = await readEnvironmentConfig(mount.hostPath, captured.tree, origin);
  } catch (error) {
    throw new HeadEnvironmentUnreadable(error instanceof Error ? error.message : String(error));
  }
  const read = { config: head, tree: captured.tree };
  if (!head) {
    return record && { config: record.config, ref: record.ref, head: read };
  }
  if (!record) {
    const { source, image, dockerfile, context, setup, cache, services } = head;
    return {
      config: { source, image, dockerfile, context, setup, cache, services, checks: [] },
      ref: captured.tree,
      head: read,
    };
  }
  return {
    config: {
      ...record.config,
      image: head.image,
      dockerfile: head.dockerfile,
      context: head.context,
      services: head.services,
    },
    ref: captured.tree,
    head: read,
  };
}
