import { SwarmloopError } from '../../../core/errors/swarmloop-error';
import { commitIdentity, gitDetail, gitUnrecorded, type CommitAuthor } from '../../../git/git';
import { gitAt, type Tree } from '../../commit/git';

/** Reads the identity a run's commits carry: null for a run with no starter. Called only when a commit has to be checked. */
export type IdentityOf = () => Promise<CommitAuthor | null>;

/** What of a commit is made again: its tree, parents, who made it, when it was authored and its message. */
interface Made {
  tree: string;
  parents: string[];
  author: CommitAuthor;
  committer: CommitAuthor;
  authorDate: string;
  message: string;
}

/** The commits of HEAD that no remote-tracking ref has, oldest first. A read of the checkout, so it adds no command to the transcript. */
async function unpushed(tree: Tree): Promise<string[]> {
  try {
    const listed = await gitUnrecorded([
      '-C',
      tree.path,
      'rev-list',
      '--reverse',
      '--topo-order',
      'HEAD',
      '--not',
      '--remotes',
    ]);
    return listed.split('\n').filter(Boolean);
  } catch (error) {
    throw new SwarmloopError(`${tree.repo} push failed: ${gitDetail(error)}`);
  }
}

async function readCommit(tree: Tree, sha: string): Promise<Made> {
  const out = await gitAt(
    tree,
    ['log', '-1', '--date=raw', '--format=%T%n%P%n%an%n%ae%n%cn%n%ce%n%ad%n%B', sha],
    'push failed',
  );
  const [treeSha = '', parents = '', an = '', ae = '', cn = '', ce = '', authorDate = '', ...message] = out.split('\n');
  return {
    tree: treeSha,
    parents: parents.split(' ').filter(Boolean),
    author: { name: an, email: ae },
    committer: { name: cn, email: ce },
    authorDate,
    message: message.join('\n'),
  };
}

function isIdentity(who: CommitAuthor, identity: CommitAuthor): boolean {
  return who.name === identity.name && who.email === identity.email;
}

/**
 * Makes each commit of the branch that is not on the remote again as `identity`, when its author or committer is
 * someone else or a parent of it was made again: the same tree, message and author date. A commit a remote-tracking
 * ref already has is never rewritten. The branch moves to the new tip; the index and the files stay.
 * A run with no identity (no starter) keeps its commits as they are.
 */
export async function remakeUnpushed(tree: Tree, identity: IdentityOf): Promise<void> {
  const range = await unpushed(tree);
  if (range.length === 0) {
    return;
  }
  const person = await identity();
  if (!person) {
    return;
  }
  const { env } = await commitIdentity(tree.path, person);
  const remade = new Map<string, string>();
  for (const sha of range) {
    const commit = await readCommit(tree, sha);
    const parents = commit.parents.map((parent) => remade.get(parent) ?? parent);
    const moved = parents.some((parent, index) => parent !== commit.parents[index]);
    if (!moved && isIdentity(commit.author, person) && isIdentity(commit.committer, person)) {
      continue;
    }
    const made = await gitAt(
      tree,
      ['commit-tree', commit.tree, ...parents.flatMap((parent) => ['-p', parent]), '-m', commit.message],
      'push failed',
      { ...env, GIT_AUTHOR_DATE: commit.authorDate },
    );
    remade.set(sha, made);
  }
  const old = range[range.length - 1] ?? '';
  const tip = remade.get(old);
  if (tip) {
    await gitAt(tree, ['update-ref', 'HEAD', tip, old], 'push failed');
  }
}
