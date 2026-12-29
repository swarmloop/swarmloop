import { existsSync, readFileSync, writeFileSync } from 'fs';
import { KeyedQueue } from '../../core/runtime/concurrency/keyed-queue';
import { outsideHaltScope, untilScopeHalted } from '../../core/runtime/halt-scope';
import { CodeHostRegistry } from '../../integrations/code-host/code-host.registry';
import { SwarmloopError } from '../../core/errors/swarmloop-error';
import { originRef, promptBase } from '../base-ref';
import type { RebaseHosts } from './types';
import { redact } from '../../config/env/redact';
import { git, GIT_LIMITS, gitDetail } from '../git';
import { withGitHostRetries } from '../host-retry';
import { cloneSource } from './clone-index';
import { resolveGitPath } from './hidden-worktree';

/** The names of a repository's default branch, tried in this order. */
export const DEFAULT_BRANCHES = ['main', 'master'];

export async function storedBase(
  cwd: string,
  repo: string,
  origin: string | null,
  prompt: string | null,
  hosts: RebaseHosts,
  step: 'prepare' | 'rebase',
): Promise<string> {
  const wanted = promptBase(prompt);
  if (!origin) {
    if (wanted.kind === 'named') {
      throw new SwarmloopError(`${repo} has no ${originRef(wanted.name)}`);
    }
    return 'HEAD';
  }
  const names = wanted.kind === 'named' ? [wanted.name] : DEFAULT_BRANCHES;
  for (const name of names) {
    if (await fetchSource(cwd, repo, origin, name, hosts, step)) {
      return originRef(name);
    }
  }
  const missing = wanted.kind === 'named' ? originRef(wanted.name) : 'origin/master';
  throw new SwarmloopError(`${repo} has no ${missing}`);
}

/** Fetches one branch of origin into its remote-tracking ref. False when origin has no such branch. */
export async function fetchBranch(
  cwd: string,
  repo: string,
  origin: string | null,
  branch: string,
  hosts: RebaseHosts,
): Promise<boolean> {
  return origin ? fetchSource(cwd, repo, origin, branch, hosts, 'prepare') : false;
}

const checkoutFetches = new KeyedQueue({ owner: 'CheckoutFetches', ownedByProcess: true });

/** First attempt, then at most three retries when git reports `cannot lock ref`. */
const FETCH_LOCK_ATTEMPTS = 4;

/** What one fetch of one branch needs. */
interface FetchPlan {
  cwd: string;
  repo: string;
  origin: string;
  /** The push URL with the token; null fetches from the remote named `origin`. */
  url: string | null;
  refspec: string;
  name: string;
  secret: string;
  step: 'prepare' | 'rebase';
}

/** What a fetch answered itself: git's two answers about the ref, and the one it fetched. */
type FetchOutcome = { kind: 'fetched' } | { kind: 'missing' } | { kind: 'locked'; detail: string };

/** Fetch one source branch. One fetch runs at a time per checkout. A missing ref tries the next candidate. A ref lock is retried. A failure without the host's answer is retried by the host policy, then the code host's API decides: its refusal or missing repository stops the step, anything else is a wait. Any other fetch failure stops the step. */
async function fetchSource(
  cwd: string,
  repo: string,
  origin: string,
  name: string,
  hosts: RebaseHosts,
  step: 'prepare' | 'rebase',
): Promise<boolean> {
  const registry = registryFor(hosts);
  const auth = registry.pushAuth(origin);
  const url = auth.url;
  const refspec = `+refs/heads/${name}:refs/remotes/origin/${name}`;
  const secret = auth.token;
  if (!url && (origin.startsWith('git@') || origin.startsWith('ssh://'))) {
    throw new SwarmloopError(sshFailure(repo, origin, registry, step));
  }
  const checkout = await cloneSource(cwd);
  // The fetch of a checkout is shared by every run that queues on it: it goes on for all of them, and a halt ends only this caller's wait.
  return untilScopeHalted(
    outsideHaltScope(() =>
      checkoutFetches.run(checkout, () => fetchLocked({ cwd, repo, origin, url, refspec, name, secret, step }, hosts)),
    ),
  );
}

async function fetchLocked(plan: FetchPlan, hosts: RebaseHosts): Promise<boolean> {
  const { cwd, repo, origin, url, refspec, name, secret, step } = plan;
  const args = ['-C', cwd, 'fetch', url ?? 'origin', refspec];
  const attempt = () =>
    withGitHostRetries(url, hosts.clock, () => fetchOnce(args, secret), hosts.readerFor(origin), secret);
  try {
    let outcome = await attempt();
    for (let tries = 1; outcome.kind === 'locked' && tries < FETCH_LOCK_ATTEMPTS; tries += 1) {
      outcome = await attempt();
    }
    if (outcome.kind === 'missing') {
      return false;
    }
    if (outcome.kind === 'locked') {
      throw new SwarmloopError(`${repo} ${step} failed: ${outcome.detail}`);
    }
    if (url) {
      await clearFetchedToken(cwd, name, secret);
    }
    return true;
  } catch (error) {
    if (error instanceof SwarmloopError) {
      throw error;
    }
    throw new SwarmloopError(`${repo} ${step} failed: ${redact(gitDetail(error), { secret: secret.trim() })}`);
  }
}

/** One git fetch. The ref git says is missing or locked is its own answer, returned; any other failure is thrown to the host policy. */
async function fetchOnce(args: string[], secret: string): Promise<FetchOutcome> {
  try {
    await git(args, { GIT_TERMINAL_PROMPT: '0' }, { timeoutMs: GIT_LIMITS.fetch });
    return { kind: 'fetched' };
  } catch (error) {
    const detail = redact(gitDetail(error), { secret: secret.trim() });
    if (detail.includes("couldn't find remote ref")) {
      return { kind: 'missing' };
    }
    if (detail.includes('cannot lock ref')) {
      return { kind: 'locked', detail };
    }
    throw error;
  }
}

function registryFor(hosts: RebaseHosts): CodeHostRegistry {
  return CodeHostRegistry.create(hosts, hosts.clock);
}

function sshFailure(repo: string, origin: string, registry: CodeHostRegistry, step: 'prepare' | 'rebase'): string {
  const name = registry.forOrigin(origin);
  if (!name) {
    return `${repo} ${step} failed: code host is missing`;
  }
  const host = registry.credentials(name);
  if (!host.token.trim()) {
    return `${repo} ${step} failed: ${host.tokenKey} is missing`;
  }
  if (!host.baseUrl.trim()) {
    return `${repo} ${step} failed: ${host.baseKey} is missing`;
  }
  return `${repo} ${step} failed: origin is not ${host.baseKey}`;
}

/** The text without the token, plain and URI-encoded. It rewrites git's own files, so it masks nothing else. */
function withoutToken(text: string, token: string): string {
  return text.split(token).join('***').split(encodeURIComponent(token)).join('***');
}

/** The fetch URL stays in FETCH_HEAD and the remote-tracking reflog. Drop the token from both. */
async function clearFetchedToken(cwd: string, branch: string, secret: string): Promise<void> {
  if (!secret.trim()) {
    return;
  }
  for (const name of ['FETCH_HEAD', `logs/refs/remotes/origin/${branch}`]) {
    const target = await resolveGitPath(cwd, name);
    if (!target || !existsSync(target)) {
      continue;
    }
    const text = readFileSync(target, 'utf8');
    const cleaned = withoutToken(text, secret.trim());
    if (cleaned !== text) {
      writeFileSync(target, cleaned);
    }
  }
}
