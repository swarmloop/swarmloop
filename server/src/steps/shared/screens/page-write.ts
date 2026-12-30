import type { AppConfig } from '../../../config/env/env';
import type { PageChange } from '../../../contract/backlog/plan-chat';
import type { PlanReplyResult } from '../../../agent-result/definitions/plan/reply';
import type { SandboxMount } from '../../../core/files/sandbox-mount';
import type { DocumentRepository } from '../../../history/documents/document.repository';
import type { RunRepository } from '../../../history/runs/run.repository';
import type { ArtifactValue } from '../../contract/step-contract';
import { ARTIFACTS } from '../../contract/artifacts';
import { approvedLooks, type ApprovedLook } from './approved-looks';
import { changePages } from './page-changes';
import { pageNamesOf } from './page-names';

/** What a reply's page changes did: the changes that moved the list, and the list they leave; null when none moved it. */
export interface PageMove {
  changes: PageChange[];
  pages: string[] | null;
}

/** The checked pages of a run as one reply sees them: what it may change and how the change is written. */
export interface CheckedPages {
  /** Whether a reply may carry page changes: the project names screens or the stored list is not empty. */
  offered: boolean;
  /** Why the reply's page changes cannot be applied, in plain words; none when they can. */
  errors(reply: PlanReplyResult): string[];
  /** The errors of an answer's page changes: an answer only takes pages off, so each add is refused. */
  answerErrors(reply: PlanReplyResult): string[];
  /** The page changes that move the list, and the list they leave. */
  write(reply: PlanReplyResult): PageMove;
}

interface PageWriteDeps {
  config: AppConfig;
  runs: Pick<RunRepository, 'findById'>;
  documents: DocumentRepository;
}

/** What a run that offers no page changes has: nothing to check, change or write. */
const NONE: CheckedPages = {
  offered: false,
  errors: () => [],
  answerErrors: () => [],
  write: () => ({ changes: [], pages: null }),
};

/**
 * The checked pages of a run for its replies, the one owner of a change to them. `mounts` are the repositories whose screens
 * name the pages an add may use; an answer gives none, since it only takes pages off.
 */
export async function checkedPagesOf(
  deps: PageWriteDeps,
  run: { key: string; parentRunId?: number | null },
  mounts: SandboxMount[] = [],
): Promise<CheckedPages> {
  const known = await pageNamesOf(mounts);
  const stored = await storedPages(deps.documents, run.key);
  if (known.length === 0 && stored.length === 0) return NONE;
  return checkedPagesWith(stored, known, await approvedLooks(run, deps));
}

/** The stored checked pages, read once by run and artifact. */
async function storedPages(documents: DocumentRepository, key: string): Promise<string[]> {
  const body = await documents.latestBody(key, ARTIFACTS.checkPages.kind);
  return body ? ARTIFACTS.checkPages.parse(body) : [];
}

function checkedPagesWith(stored: string[], known: string[], looks: ApprovedLook[]): CheckedPages {
  const apply = (reply: PlanReplyResult) =>
    changePages({ pages: stored, changes: reply.pageChanges ?? [], known, looks });
  return {
    offered: true,
    errors: (reply) => apply(reply).errors,
    answerErrors: (reply) => {
      const changes = reply.pageChanges ?? [];
      const adds = changes
        .filter((change) => change.action === 'add')
        .map((change) => `cannot add ${change.page}: an answer only takes pages off`);
      const removals = changes.filter((change) => change.action === 'remove');
      return [...adds, ...changePages({ pages: stored, changes: removals, known: [], looks }).errors];
    },
    write: (reply) => {
      const { changes, pages } = apply(reply);
      return { changes, pages: changes.length > 0 ? pages : null };
    },
  };
}

/** The output that writes the checked pages a move left; none when the move left the list as it was. */
export function pageOutputs(moved: PageMove): ArtifactValue[] {
  return moved.pages ? [{ artifact: ARTIFACTS.checkPages, value: moved.pages }] : [];
}
