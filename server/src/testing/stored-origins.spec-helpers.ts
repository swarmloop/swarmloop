import { existsSync, readdirSync } from 'fs';
import { join } from 'path';
import { CheckoutRepository } from '../history/accounts/checkout.repository';
import { git } from './git-fixture';

/** The origin a checkout stores for a repository that is a clone or one of its worktrees: what `git remote get-url origin` shows there. */
export function storedOrigin(cwd: string): () => Promise<string> {
  const origin = git(cwd, ['remote', 'get-url', 'origin']);
  return async () => origin;
}

/** What the server stores when a folder is added: the origin it shows, or '' for a folder with no origin remote. */
function originOrNone(cwd: string): string {
  return git(cwd, ['remote']).split('\n').includes('origin') ? git(cwd, ['remote', 'get-url', 'origin']) : '';
}

/** Stores, as the server does when a folder is added, the origin each git folder of `dir` shows. */
export async function storeOrigins(
  app: { get: (token: typeof CheckoutRepository) => CheckoutRepository },
  dir: string,
) {
  for (const name of existsSync(dir) ? readdirSync(dir) : []) {
    if (existsSync(join(dir, name, '.git'))) {
      await app.get(CheckoutRepository).saveCheckout(name, '', originOrNone(join(dir, name)));
    }
  }
}
