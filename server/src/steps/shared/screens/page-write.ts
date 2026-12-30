import type { AppConfig } from '../../../config/env/env';
import type { Clock } from '../../../core/clock';
import type { PageChange } from '../../../contract/backlog/plan-chat';
import type { SandboxMount } from '../../../core/files/sandbox-mount';
import type { PlanChatStore } from '../../../history/backlog/plan-chat.store';
import type { DocumentRepository } from '../../../history/documents/document.repository';
import type { RunEntity } from '../../../history/entities';
import type { RunRepository } from '../../../history/runs/run.repository';
import type { ArtifactValue } from '../../contract/step-contract';
import { ARTIFACTS } from '../../contract/artifacts';
import type { PlanResult } from '../../../agent-result/definitions/plan/plan';
import type { ModelStepContext } from '../../model-step-context';
import { buildRevision } from '../planning/plan-revision';
import { chainLooks, type ApprovedLook } from './approved-looks';
import { changePages, type PageChanges } from './page-changes';
import { pageNamesOf } from './page-names';

/**
 * The checked pages of a run as a visit or a reply starts from: the stored list, the page names the screens give, and the
 * approved looks the run keeps. This module is the one owner of a change to the checked pages: every result and reply
 * that changes them is checked and written here.
 */
export interface CheckedPages {
  stored: string[];
  known: string[];
  /** Whether a result offers page changes: the screens name pages or the stored list has some. */
  offered: boolean;
  /** The approved looks of the run's chain, whose pages are always checked, whether or not a change is offered. */
  looks: ApprovedLook[];
  /** The looks a result names as its own, resolved against the run's chain the way `looks` are: the chain is read once. */
  ownLooks(own: NonNullable<PlanResult['approvedLooks']>): Promise<ApprovedLook[]>;
}

/** What a result or a reply carries of the checked pages: its page changes and the looks it names. */
interface PageResult {
  pageChanges?: PageChange[];
  approvedLooks?: { page: string }[];
}

/** What a result's page changes do to the stored list: the changes that moved it, and the new list when it differs. */
export interface PageMove {
  changes: PageChange[];
  pages: string[] | null;
}

/** What the checked pages read: the stored list, the approved looks of the run and its epics, and the page names of the screens. */
type PageDeps = { config: AppConfig; runs: Pick<RunRepository, 'findById'>; documents: DocumentRepository };

/** The checked pages of a visit, from the list the step reads and the page names its mounts' screens give. */
export async function visitPages(deps: PageDeps, ctx: ModelStepContext, known: string[]): Promise<CheckedPages> {
  return pagesOf(deps, ctx.opened.run, (await ctx.reread(ARTIFACTS.checkPages)) ?? [], known);
}

/** The checked pages a reply or a step's answer sees: the stored list and the page names of the mounted screens. */
export async function replyPages(deps: PageDeps, run: RunEntity, mounts: SandboxMount[] = []): Promise<CheckedPages> {
  return pagesOf(deps, run, await storedPages(deps.documents, run.key), await pageNamesOf(mounts));
}

/** The stored checked pages, read once by run and artifact. */
async function storedPages(documents: DocumentRepository, key: string): Promise<string[]> {
  const body = await documents.latestBody(key, ARTIFACTS.checkPages.kind);
  return body ? ARTIFACTS.checkPages.parse(body) : [];
}

async function pagesOf(
  deps: PageDeps,
  run: { key: string; parentRunId?: number | null },
  stored: string[],
  known: string[],
): Promise<CheckedPages> {
  const offered = stored.length > 0 || known.length > 0;
  const chain = await chainLooks(deps, run);
  return { stored, known, offered, looks: chain.looks, ownLooks: (own) => chain.own(own) };
}

/** The changes of a result applied to the checked pages; a result that offers none applies none. */
function applied(pages: CheckedPages, result: PageResult, extra: ApprovedLook[] = []): PageChanges {
  return changePages({
    pages: pages.stored,
    changes: pages.offered ? (result.pageChanges ?? []) : [],
    known: pages.known,
    looks: [...pages.looks, ...extra],
    pinned: (result.approvedLooks ?? []).map((look) => look.page),
  });
}

/**
 * Why a result's page changes cannot be applied, in plain words; none when none is offered or asked. A page the result
 * also draws cannot be taken off, since its drawing would keep it.
 */
export function pageErrors(pages: CheckedPages, result: PageResult, drawn: readonly string[] = []): string[] {
  const changes = result.pageChanges ?? [];
  if (!pages.offered || changes.length === 0) return [];
  const drawnOff = changes
    .filter((change) => change.action === 'remove' && drawn.includes(change.page))
    .map((change) => `cannot take off ${change.page}: this result also draws it`);
  return [...applied(pages, result).errors, ...drawnOff];
}

/** The errors of a step's answer: an answer only takes pages off, so each add is refused. */
export function answerErrors(pages: CheckedPages, result: PageResult): string[] {
  const changes = result.pageChanges ?? [];
  const adds = changes
    .filter((change) => change.action === 'add')
    .map((change) => `cannot add ${change.page}: an answer only takes pages off`);
  const removals = changes.filter((change) => change.action === 'remove');
  return [...adds, ...pageErrors(pages, { ...result, pageChanges: removals })];
}

/**
 * What a result's page changes do to the stored list. `extra` are the kept looks the result names, resolved. The list is
 * written only when its content differs from the stored one, so an add and a take-off of equal length count; the changes
 * are returned whenever they moved the list.
 */
export function pageWrite(pages: CheckedPages, result: PageResult, extra: ApprovedLook[] = []): PageMove {
  const moved = applied(pages, result, extra);
  const differs = JSON.stringify(moved.pages) !== JSON.stringify(pages.stored);
  return { changes: moved.changes, pages: differs ? moved.pages : null };
}

/** The checked pages after a result's changes, with the pages of the kept looks: what the drawings may approve. */
export function pagesAfter(pages: CheckedPages, result: PageResult): string[] {
  return applied(pages, result).pages;
}

/** The output that writes the checked pages a move left; none when the move left the list as it was. */
export function pageOutputs(moved: PageMove): ArtifactValue[] {
  return moved.pages ? [{ artifact: ARTIFACTS.checkPages, value: moved.pages }] : [];
}

/** The reason of a revision that only changes the checked pages, in plain words. */
function pagesReason(changes: readonly PageChange[]): string {
  return `Checked pages: ${changes.map((change) => `${change.action === 'add' ? 'added' : 'took off'} ${change.page}`).join(', ')}`;
}

/**
 * Appends the revision that names a change of the checked pages, so reviewers see them with their reasons. Nothing is written
 * without a chat or a change, and a repeat of the last revision (a stop before the list was stored, then a retry) appends
 * nothing.
 */
export async function recordPageChanges(
  planChat: Pick<PlanChatStore, 'read' | 'appendRevision'> | undefined,
  key: string,
  items: string[],
  changes: readonly PageChange[],
  at: string,
  reason = pagesReason(changes),
): Promise<void> {
  if (!planChat || changes.length === 0) return;
  const log = await planChat.read(key);
  const last = log.revisions[log.revisions.length - 1];
  if (last?.reason === reason && JSON.stringify(last.pages) === JSON.stringify(changes)) return;
  const revision = buildRevision({ before: items, after: items, pages: changes, reason, known: log.revisions, at });
  await planChat.appendRevision(key, revision);
}

/**
 * Writes a step's answer that changed the checked pages: the revision that names them, with the question as its reason,
 * first, then the list, so a stop between the two writes cannot lose the revision. A move that changed no page writes nothing.
 */
export async function storeAnswerPages(
  deps: {
    chat: Pick<PlanChatStore, 'read' | 'appendRevision'>;
    documents: Pick<DocumentRepository, 'putDocument'>;
    clock: Pick<Clock, 'iso'>;
  },
  run: RunEntity,
  moved: PageMove,
  question: string,
): Promise<void> {
  if (!moved.pages) return;
  await recordPageChanges(deps.chat, run.key, [], moved.changes, deps.clock.iso(), question);
  await deps.documents.putDocument(run, ARTIFACTS.checkPages.kind, ARTIFACTS.checkPages.format(moved.pages));
}
