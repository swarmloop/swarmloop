import { GitCommandFailed, SwarmloopError } from '../../core/errors/swarmloop-error';
import { redact } from '../../config/env/redact';
import { git, gitDetail, gitRaw } from '../../git/git';

export interface Tree {
  repo: string;
  path: string;
}

export async function status(tree: Tree): Promise<string> {
  try {
    return await gitRaw(['-C', tree.path, 'status', '--porcelain=v1', '-z', '-uall']);
  } catch (error) {
    throw new SwarmloopError(`${tree.repo} status failed: ${gitDetail(error)}`);
  }
}

export async function gitAt(
  tree: Tree,
  args: string[],
  failure: string,
  env?: NodeJS.ProcessEnv,
  secret?: string,
): Promise<string> {
  try {
    return await git(['-C', tree.path, ...args], env);
  } catch (error) {
    const detail = gitDetail(error);
    const redacted = redact(detail, { secret });
    const { code, killed } = error as { code?: unknown; killed?: unknown };
    throw new GitCommandFailed(
      `${tree.repo} ${failure}: ${redacted}`,
      typeof code === 'number' ? code : null,
      killed === true,
    );
  }
}
