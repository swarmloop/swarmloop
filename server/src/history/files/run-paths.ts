import { rm } from 'fs/promises';
import { join } from 'path';
import type { AppConfig } from '../../config/env/env';
import { resolveRepoRoot } from '../../config/env/repo-root';
import { runFolder } from '../../core/files/run-folder';

export function root(config: AppConfig): string {
  return resolveRepoRoot(config.env.SWARMLOOP_ROOT, __dirname);
}

export function runDir(config: AppConfig, key: string): string {
  return join(root(config), 'runs', key);
}

/** The same removal without holding up the event loop, for trees as large as a worktree with its installed dependencies. */
export function removeTreeAsync(path: string): Promise<void> {
  return rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

/** Where uploaded files wait until a message or a run takes them. */
export function uploadsDir(config: AppConfig): string {
  return join(root(config), 'data', 'uploads');
}

/** The run's read-only files. They sit beside its agent state and stay until retention removes the run folder. */
export function attachmentsDir(config: AppConfig, key: string): string {
  return join(runFolder(root(config), key), 'attachments');
}

/**
 * The run's pictures: references, mockups and screenshots, read only for every agent.
 * They sit beside its agent state and stay until retention removes the run folder.
 */
export function imagesDir(config: AppConfig, key: string): string {
  return join(runFolder(root(config), key), 'images');
}

/** Where the files a check wrote (screenshots, videos, traces) are kept, under the run's pictures. */
export function checkFilesDir(config: AppConfig, key: string): string {
  return join(imagesDir(config, key), 'check-files');
}
