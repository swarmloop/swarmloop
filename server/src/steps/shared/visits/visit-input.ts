import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { basename } from 'node:path';
import type { DocumentRepository } from '../../../history/documents/document.repository';
import type { RunEntity } from '../../../history/runs/run.entity';
import { readPlanChat, PLAN_CHAT_KIND } from '../../../contract/backlog/plan-chat';
import type { StepName } from '../../../contract/steps/steps';
import { changeFingerprint } from '../../../git/change-fingerprint';
import { git } from '../../../git/worktree-tree';
import { mountsForRun } from '../../../sandbox/launch/launch';
import { ARTIFACTS } from '../../contract/artifacts';
import type { Issue } from '../../contract/step-contract';
import { currentPlan } from '../planning/current-plan';
import type { RepositoryAccess } from '../git-work/repository-access';
import { handoffText } from './handoff';

/** What an agent visit is given, as texts. Nothing here is a time, an id or a counter. */
export interface VisitInputParts {
  heads: { repo: string; commit: string }[];
  checklist: string[];
  handoff: string;
  answers: string[];
  returns: string[];
  findings: string[];
  instruction: string;
  /** The fingerprint of the tree a review judges, work not yet committed included. Unset for a step that reads heads only. */
  tree?: string;
  /** Implement's stored results, which a review judges with the tree. Unset for a step that does not read them. */
  account?: string[];
}

const ISO_TIME = /\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?/g;
const EPOCH_MS = /\b\d{13}\b/g;
const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const ATTEMPT_ID = /\battempt[-_][0-9a-z][0-9a-z_-]*/gi;
const COUNTED = /\b(attempt|visit|revision|try|round)\b[\s#:]*\d+/gi;

/** The text without its times, ids and counters, so the same content stamped anew reads the same. */
export function normalizedText(text: string): string {
  return text
    .replace(ISO_TIME, '')
    .replace(UUID, '')
    .replace(ATTEMPT_ID, '')
    .replace(COUNTED, '$1')
    .replace(EPOCH_MS, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** The part separator and the list separator: control characters a normalized text never holds. */
const PART_END = '\u001e';
const ITEM_END = '\u001f';

function listOf(items: string[]): string {
  return items.map((item) => `${normalizedText(item)}${ITEM_END}`).join('');
}

/** A sha256 hex of the normalized parts in a fixed order. Pure: the same texts always give the same digest. */
export function visitInput(parts: VisitInputParts): string {
  const heads = [...parts.heads]
    .sort((a, b) => (a.repo < b.repo ? -1 : a.repo > b.repo ? 1 : 0))
    .map((head) => `${normalizedText(head.repo)}=${head.commit.trim()}`);
  const text = [
    heads.join(ITEM_END),
    listOf(parts.checklist),
    normalizedText(parts.handoff),
    listOf(parts.answers),
    listOf(parts.returns),
    listOf(parts.findings),
    normalizedText(parts.instruction),
    ...(parts.tree === undefined ? [] : [parts.tree]),
    ...(parts.account === undefined ? [] : [listOf(parts.account)]),
  ].join(PART_END);
  return createHash('sha256').update(text).digest('hex');
}

interface VisitInputDeps {
  documents: DocumentRepository;
  /** The folder of the run's worktrees, as the sandbox mounts it. */
  worktrees: string;
  /** Which of the run's repositories are written; the code-review input reads those only. */
  access?: RepositoryAccess;
}

type Reader = Pick<(typeof ARTIFACTS)[keyof typeof ARTIFACTS], 'readers'>;

function takes(artifact: Reader, step: string): boolean {
  return (artifact.readers as readonly string[]).includes(step);
}

/** The head of each work tree among the run's mounts, and the host path it was read at. */
export async function headsOf(
  deps: VisitInputDeps,
  run: Pick<RunEntity, 'targetPath'>,
): Promise<{ heads: VisitInputParts['heads']; paths: string[] }> {
  const heads: VisitInputParts['heads'] = [];
  const paths: string[] = [];
  for (const mount of mountsForRun(deps.worktrees, run.targetPath)) {
    // A mount that is not a work tree (a bare remote, no repository) or has no commit yet has no head to read.
    const [inside, head] = await git(mount.hostPath, ['rev-parse', '--is-inside-work-tree', 'HEAD']).then(
      (out) => out.trim().split('\n'),
      () => [],
    );
    if (inside === 'true' && head) {
      heads.push({ repo: basename(mount.hostPath), commit: head });
      paths.push(mount.hostPath);
    }
  }
  return { heads, paths };
}

/** The heads and paths of the written repositories only, with the same indexes; a target path is no repository and stays. */
async function writtenHeadsOf(
  deps: VisitInputDeps,
  run: Pick<RunEntity, 'id' | 'parentRunId' | 'targetPath'>,
): Promise<{ heads: VisitInputParts['heads']; paths: string[] }> {
  const found = await headsOf(deps, run);
  if (!deps.access || run.targetPath) return found;
  const written = new Set(
    await deps.access.written(
      run,
      found.heads.map((head) => head.repo),
    ),
  );
  const keep = found.heads.map((head) => written.has(head.repo));
  return {
    heads: found.heads.filter((_, at) => keep[at]),
    paths: found.paths.filter((_, at) => keep[at]),
  };
}

function findingsOf(body: string | null): string[] {
  const issues: Issue[] = body ? ARTIFACTS.issues.parse(body) : [];
  return issues.map((issue) => `${issue.source}\n${issue.title}\n${issue.body}`);
}

/**
 * The steps whose input is the tree, the brief and implement's account. The tree is each head plus a read-only
 * fingerprint of the uncommitted changes by their bytes, since implement's fix stays uncommitted until the commit step
 * after review. Implement's account is its stored results: an answer to a return that changes no file is judged by
 * the review through them, so a new account is a new round. What planners say between review rounds is not a
 * review's input: a round on the same tree, brief, instructions and account is the same round, whatever was
 * answered in between.
 */
const TREE_BRIEF_AND_ACCOUNT_STEPS: readonly string[] = ['code-review'];

/** Gathers the parts of the input of one step's visit from the run's documents, its plan chat and its worktrees. */
export async function readVisitInput(
  deps: VisitInputDeps,
  run: Pick<RunEntity, 'id' | 'parentRunId' | 'key' | 'targetPath' | 'prompt'>,
  step: string,
  instruction = '',
): Promise<string> {
  if (TREE_BRIEF_AND_ACCOUNT_STEPS.includes(step)) {
    const { heads, paths } = await writtenHeadsOf(deps, run);
    const changes = await Promise.all(paths.map((path) => changeFingerprint(path)));
    const account = await Promise.all(
      [ARTIFACTS.implementationResult, ARTIFACTS.implementationImproveResult].map((artifact) =>
        deps.documents.latestBody(run.key, artifact.kind),
      ),
    );
    return visitInput({
      heads,
      tree: heads.map((head, at) => `${normalizedText(head.repo)}=${changes[at]}`).join(ITEM_END),
      account: account.filter((body): body is string => body !== null),
      checklist: [],
      handoff: '',
      answers: [],
      returns: [],
      findings: [],
      instruction: `${run.prompt ?? ''}${instruction}`,
    });
  }
  const { documents } = deps;
  const stored = (artifact: Reader & { kind: string }) =>
    takes(artifact, step) ? documents.latestBody(run.key, artifact.kind) : Promise.resolve(null);
  const [plan, handoff, answers, returns, issues, chat] = await Promise.all([
    currentPlan(documents, run.key),
    stored(ARTIFACTS.handoff),
    stored(ARTIFACTS.answers),
    stored(ARTIFACTS.return),
    stored(ARTIFACTS.issues),
    documents.latestBody(run.key, PLAN_CHAT_KIND),
  ]);
  const messages = readPlanChat(chat)
    .entries.filter((entry) => entry.kind === undefined || entry.kind === 'answer')
    .map((entry) => entry.text);
  return visitInput({
    heads: (await headsOf(deps, run)).heads,
    checklist: plan?.items ?? [],
    handoff: handoffText(handoff),
    answers: [...(answers ? [answers] : []), ...messages],
    returns: returns ? [returns] : [],
    findings: findingsOf(issues),
    instruction,
  });
}

/** The digest of a base and the normalized text of each text: the same words always give the same digest. */
export function textDigest(base: string, texts: string[]): string {
  return createHash('sha256')
    .update(`${base}${PART_END}${listOf(texts)}`)
    .digest('hex');
}

/** What an agent start that is not a step's visit runs on. */
export interface StartInputParts {
  /** The step whose input the start shares, read as a hop reads it. Unset for a start with no step's input. */
  visitOf?: StepName;
  /** The instruction the step's input is read with. */
  prompt?: string;
  /** The texts the start takes besides: a role, a brief, the entries of a turn. */
  texts: string[];
}

/**
 * The digest of an agent start that is not a step's visit: the digest of the input of `visitOf`, when it is set, then
 * the normalized text of each text. Null when the input of `visitOf` cannot be read because the run has neither a
 * target path nor worktrees, so the start is not compared.
 */
export async function startInput(
  deps: VisitInputDeps,
  run: Pick<RunEntity, 'id' | 'parentRunId' | 'key' | 'targetPath' | 'prompt'>,
  input: StartInputParts,
): Promise<string | null> {
  let base = '';
  if (input.visitOf) {
    if (!run.targetPath && !existsSync(deps.worktrees)) return null;
    base = await readVisitInput(deps, run, input.visitOf, input.prompt ?? '');
  }
  return textDigest(base, input.texts);
}
