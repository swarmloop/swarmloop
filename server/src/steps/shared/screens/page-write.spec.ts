import { readPlanChat, type PageChange, type PlanRevision } from '../../../contract/backlog/plan-chat';
import { ARTIFACTS } from '../../contract/artifacts';
import type { ApprovedLook } from './approved-looks';
import {
  answerErrors,
  pageErrors,
  pageWrite,
  recordPageChanges,
  storeAnswerPages,
  type CheckedPages,
} from './page-write';

const add = (page: string): PageChange => ({ page, action: 'add', reason: `add ${page}` });
const remove = (page: string): PageChange => ({ page, action: 'remove', reason: `take ${page} off` });
const look = (page: string): ApprovedLook => ({ page, scheme: 'light', owner: 'run-1', name: `${page}.png` });
const AT = '2026-12-30T10:00:00.000Z';

/** The checked pages of a run as a visit or a reply sees them, with the looks the run keeps. */
function pagesWith(stored: string[], known: string[], looks: ApprovedLook[] = []): CheckedPages {
  return { stored, known, offered: true, looks, ownLooks: () => Promise.resolve([]) };
}

describe('pageErrors', () => {
  const checked = pagesWith(['home', 'settings'], ['home', 'settings']);

  it('gives no error when no change is offered', () => {
    const notOffered: CheckedPages = {
      stored: [],
      known: [],
      offered: false,
      looks: [],
      ownLooks: () => Promise.resolve([]),
    };
    expect(pageErrors(notOffered, { pageChanges: [add('ghost')] })).toEqual([]);
  });

  it('refuses an unknown added page and a take-off of a kept look', () => {
    expect(
      pageErrors(pagesWith(['home', 'settings'], ['home', 'settings'], [look('home')]), {
        pageChanges: [add('ghost'), remove('home')],
      }),
    ).toEqual([
      'cannot add ghost: the screens do not name a page of that name',
      'cannot take off home: it has an approved look, and approved looks are always checked',
    ]);
  });

  it('refuses a take-off of a page the result itself names as an approved look', () => {
    expect(pageErrors(checked, { pageChanges: [remove('settings')], approvedLooks: [{ page: 'settings' }] })).toEqual([
      'cannot take off settings: it has an approved look, and approved looks are always checked',
    ]);
  });

  it('refuses taking off a page the same result draws', () => {
    expect(pageErrors(checked, { pageChanges: [remove('settings')] }, ['settings'])).toEqual([
      'cannot take off settings: this result also draws it',
    ]);
  });

  it('gives no error for a change the screens allow', () => {
    expect(pageErrors(checked, { pageChanges: [remove('settings')] })).toEqual([]);
  });
});

describe('answerErrors', () => {
  it('refuses every add of an answer, and allows a take-off', () => {
    const checked = pagesWith(['home', 'settings'], ['home', 'settings', 'ghost']);
    expect(answerErrors(checked, { pageChanges: [add('ghost'), remove('settings')] })).toEqual([
      'cannot add ghost: an answer only takes pages off',
    ]);
  });

  it('refuses a take-off of a page the answer names as an approved look', () => {
    const checked = pagesWith(['home'], ['home']);
    expect(answerErrors(checked, { pageChanges: [remove('home')], approvedLooks: [{ page: 'home' }] })).toEqual([
      'cannot take off home: it has an approved look, and approved looks are always checked',
    ]);
  });
});

describe('pageWrite', () => {
  const checked = pagesWith(['home', 'old'], ['home', 'settings', 'old']);

  it('writes the shorter list when a page is taken off', () => {
    const write = pageWrite(checked, { pageChanges: [remove('old')] });
    expect(write).toEqual({ changes: [remove('old')], pages: ['home'] });
  });

  it('writes an add with a take-off of equal length, since the content differs', () => {
    const write = pageWrite(checked, { pageChanges: [add('settings'), remove('old')] });
    expect(write).toEqual({ changes: [add('settings'), remove('old')], pages: ['home', 'settings'] });
  });

  it('writes nothing when the list is unchanged', () => {
    expect(pageWrite(checked, { pageChanges: [add('home')] })).toEqual({ changes: [], pages: null });
  });

  it('applies no change when none is offered', () => {
    const notOffered: CheckedPages = { ...checked, offered: false };
    expect(pageWrite(notOffered, { pageChanges: [remove('old')] })).toEqual({ changes: [], pages: null });
  });

  it('keeps the page of a look the result names, once it is kept', () => {
    const write = pageWrite(pagesWith(['home'], ['home']), { pageChanges: [] }, [look('backlogs')]);
    expect(write).toEqual({ changes: [], pages: ['home', 'backlogs'] });
  });
});

describe('recordPageChanges', () => {
  /** An in-memory plan chat: the read and the append the store offers, with the version written once. */
  function chatOf() {
    const revisions: PlanRevision[] = [];
    return {
      revisions,
      read: async () => ({ ...readPlanChat(null), revisions: [...revisions] }),
      appendRevision: async (_key: string, revision: PlanRevision) => {
        if (!revisions.some((known) => known.version === revision.version)) revisions.push(revision);
      },
    };
  }

  it('appends one revision that names the page changes and their reasons', async () => {
    const chat = chatOf();
    await recordPageChanges(chat, 'PROJ-1', ['an item'], [remove('old')], AT);
    expect(chat.revisions).toEqual([
      {
        version: 2,
        reason: 'Checked pages: took off old',
        summary: 'Took off 1 page',
        added: [],
        changed: [],
        dropped: [],
        pages: [remove('old')],
        at: AT,
      },
    ]);
  });

  it('appends nothing for a repeat of the last revision', async () => {
    const chat = chatOf();
    await recordPageChanges(chat, 'PROJ-1', ['an item'], [remove('old')], AT);
    await recordPageChanges(chat, 'PROJ-1', ['an item'], [remove('old')], AT);
    expect(chat.revisions).toHaveLength(1);
  });

  it('writes nothing without a chat or without a change', async () => {
    const chat = chatOf();
    await recordPageChanges(undefined, 'PROJ-1', ['an item'], [remove('old')], AT);
    await recordPageChanges(chat, 'PROJ-1', ['an item'], [], AT);
    expect(chat.revisions).toEqual([]);
  });
});

describe('storeAnswerPages', () => {
  it('appends the revision of a moved list, then stores the list', async () => {
    const steps: string[] = [];
    const chat = {
      read: async () => readPlanChat(null),
      appendRevision: async () => {
        steps.push('revision');
      },
    };
    const documents = {
      putDocument: async (_run: { key: string }, kind: string, body: string) => {
        steps.push(`${kind} ${body}`);
      },
    };
    await storeAnswerPages(
      { chat, documents, clock: { iso: () => AT } },
      { key: 'PROJ-1' } as never,
      { changes: [remove('old')], pages: ['home'] },
      'Which page?',
    );
    expect(steps).toEqual(['revision', `${ARTIFACTS.checkPages.kind} ${ARTIFACTS.checkPages.format(['home'])}`]);
  });

  it('writes nothing when the move left the list as it was', async () => {
    const steps: string[] = [];
    await storeAnswerPages(
      {
        chat: {
          read: async () => readPlanChat(null),
          appendRevision: async () => {
            steps.push('revision');
          },
        },
        documents: {
          putDocument: async () => {
            steps.push('list');
          },
        },
        clock: { iso: () => AT },
      },
      { key: 'PROJ-1' } as never,
      { changes: [], pages: null },
      'Which page?',
    );
    expect(steps).toEqual([]);
  });
});
