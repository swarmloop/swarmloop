import type { PageChange } from '../../../contract/backlog/plan-chat';
import { withLookPages, type ApprovedLook } from './approved-looks';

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
