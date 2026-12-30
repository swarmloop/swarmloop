import type { PageChange } from '../../../contract/backlog/plan-chat';
import type { SandboxMount } from '../../../core/files/sandbox-mount';
import type { PlanChatStore } from '../../../history/backlog/plan-chat.store';
import type { StepResult } from '../../contract/step-contract';
import { ARTIFACTS } from '../../contract/artifacts';
import type { ModelStepContext } from '../../model-step-context';
import { buildRevision } from '../planning/plan-revision';
import { approvedLooks, withLookPages, type ApprovedLook } from './approved-looks';
import { pageNamesOf } from './page-names';

/** The checked pages a visit starts from: the stored list, the page names the screens name, and whether a change is offered. */
export interface CheckedPages {
  stored: string[];
  known: string[];
  /** Whether the screens name pages or the stored list has some; only then does a visit offer page changes. */
  offered: boolean;
}

/** What a plan's page changes come to: the errors, the checked pages after them, and the changes that changed the list. */
interface PageChanges {
  errors: string[];
  pages: string[];
  changes: PageChange[];
}

interface PageChangesInput {
  /** The checked pages as they are stored. */
  pages: readonly string[];
  /** The changes the plan asks for, in order. */
  changes: readonly PageChange[];
  /** The page names the screens of the project name. */
  known: readonly string[];
  /** The approved looks of the run: their pages are always checked. */
  looks: readonly ApprovedLook[];
}

/**
 * Applies a plan's page changes to the checked pages, the one owner of such a change. A page is added only when the
 * screens name it; a page with an approved look is never taken off; a page the screens no longer name may be taken
 * off. A change with an error is not applied, and a change that leaves the list as it is is not returned.
 */
export function changePages({ pages, changes, known, looks }: PageChangesInput): PageChanges {
  const errors: string[] = [];
  const applied: PageChange[] = [];
  let checked = withLookPages(pages, looks);
  for (const change of changes) {
    const error = errorOf(change, known, looks);
    if (error) {
      errors.push(error);
      continue;
    }
    if (!changesList(checked, change)) continue;
    checked = apply(checked, change);
    applied.push(change);
  }
  return { errors, pages: checked, changes: applied };
}

/** Whether a change moves the list: a page not listed is added, and a listed page is taken off. */
function changesList(checked: readonly string[], change: PageChange): boolean {
  return change.action === 'add' ? !checked.includes(change.page) : checked.includes(change.page);
}

/** Why a change cannot be applied, in plain words; null when it can. */
function errorOf(change: PageChange, known: readonly string[], looks: readonly ApprovedLook[]): string | null {
  if (change.action === 'add') {
    return known.includes(change.page)
      ? null
      : `cannot add ${change.page}: the screens do not name a page of that name`;
  }
  return looks.some((look) => look.page === change.page)
    ? `cannot take off ${change.page}: it has an approved look, and approved looks are always checked`
    : null;
}

/** The checked pages after one change that moves the list: an added page goes last, a page taken off leaves the list. */
function apply(checked: readonly string[], change: PageChange): string[] {
  return change.action === 'add' ? [...checked, change.page] : checked.filter((page) => page !== change.page);
}

/** The approved looks a visit keeps its pages for: those of the run when it offers page changes, none otherwise. */
export async function offeredLooks(
  checked: CheckedPages,
  run: Parameters<typeof approvedLooks>[0],
  deps: Parameters<typeof approvedLooks>[1],
): Promise<ApprovedLook[]> {
  return checked.offered ? approvedLooks(run, deps) : [];
}

/** The checked pages after a result's changes, with the pages of the approved looks kept: what the drawings may approve. */
export function pagesAfter(
  checked: CheckedPages,
  changes: readonly PageChange[],
  looks: readonly ApprovedLook[],
): string[] {
  return changePages({ pages: checked.stored, changes: checked.offered ? changes : [], known: checked.known, looks })
    .pages;
}

/** The stored checked pages and the page names of the screens of the mounted repositories, read once for a visit. */
export async function checkedPagesOf(ctx: ModelStepContext, mounts: SandboxMount[]): Promise<CheckedPages> {
  const stored = (await ctx.reread(ARTIFACTS.checkPages)) ?? [];
  const known = await pageNamesOf(mounts);
  return { stored, known, offered: stored.length > 0 || known.length > 0 };
}

/**
 * Why a result's page changes cannot be applied, in plain words; none when no change is offered or asked. A page the
 * result also draws cannot be taken off, since its drawing would keep it.
 */
export function pageChangeErrors(
  checked: CheckedPages,
  changes: readonly PageChange[],
  looks: readonly ApprovedLook[],
  drawn: readonly string[] = [],
): string[] {
  if (!checked.offered || changes.length === 0) return [];
  const errors = changePages({ pages: checked.stored, changes, known: checked.known, looks }).errors;
  const drawnOff = changes
    .filter((change) => change.action === 'remove' && drawn.includes(change.page))
    .map((change) => `cannot take off ${change.page}: this result also draws it`);
  return [...errors, ...drawnOff];
}

/** What a result writes for the checked pages: the new list when it differs from the stored one, and the changes applied. */
interface PageWrite {
  outputs: StepResult['outputs'];
  changes: PageChange[];
}

/**
 * Applies a result's page changes (none when none is offered) to the stored pages, with the approved looks' pages kept.
 * The list is written only when its content differs from the stored one, so an add and a take-off of equal length count.
 */
export function pageWrite(
  checked: CheckedPages,
  changes: readonly PageChange[],
  looks: readonly ApprovedLook[],
): PageWrite {
  const applied = changePages({
    pages: checked.stored,
    changes: checked.offered ? changes : [],
    known: checked.known,
    looks,
  });
  const differs = JSON.stringify(applied.pages) !== JSON.stringify(checked.stored);
  return {
    outputs: differs ? [{ artifact: ARTIFACTS.checkPages, value: applied.pages }] : [],
    changes: applied.changes,
  };
}

/**
 * Appends the revision that names a result's page changes, so reviewers see them with their reasons. Nothing is written
 * without a chat or a change, and a repeat of the last revision (a result stored again) appends nothing.
 */
export async function recordPageChanges(
  planChat: Pick<PlanChatStore, 'read' | 'appendRevision'> | undefined,
  key: string,
  items: string[],
  changes: readonly PageChange[],
  at: string,
): Promise<void> {
  if (!planChat || changes.length === 0) return;
  const log = await planChat.read(key);
  const reason = `Checked pages: ${changes.map((change) => `${change.action === 'add' ? 'added' : 'took off'} ${change.page}`).join(', ')}`;
  const last = log.revisions[log.revisions.length - 1];
  if (last?.reason === reason && JSON.stringify(last.pages) === JSON.stringify(changes)) return;
  const revision = buildRevision({ before: items, after: items, pages: changes, reason, known: log.revisions, at });
  await planChat.appendRevision(key, revision);
}
