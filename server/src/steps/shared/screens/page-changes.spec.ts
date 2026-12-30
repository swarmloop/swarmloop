import { readPlanChat, type PageChange, type PlanRevision } from '../../../contract/backlog/plan-chat';
import type { ApprovedLook } from './approved-looks';
import { changePages, pageChangeErrors, pageWrite, recordPageChanges } from './page-changes';

const add = (page: string): PageChange => ({ page, action: 'add', reason: `add ${page}` });
const remove = (page: string): PageChange => ({ page, action: 'remove', reason: `take ${page} off` });
const look = (page: string): ApprovedLook => ({ page, scheme: 'light', owner: 'run-1', name: `${page}.png` });
const AT = '2026-12-30T10:00:00.000Z';

describe('changePages', () => {
  it('adds a page the screens name, after the stored ones', () => {
    const result = changePages({
      pages: ['home'],
      changes: [add('settings')],
      known: ['home', 'settings'],
      looks: [],
    });
    expect(result).toEqual({ errors: [], pages: ['home', 'settings'], changes: [add('settings')] });
  });

  it('takes a page off the list', () => {
    const result = changePages({
      pages: ['home', 'settings'],
      changes: [remove('settings')],
      known: ['home', 'settings'],
      looks: [],
    });
    expect(result).toEqual({ errors: [], pages: ['home'], changes: [remove('settings')] });
  });

  it('takes off a listed page that the screens no longer name', () => {
    const result = changePages({
      pages: ['home', 'old'],
      changes: [remove('old')],
      known: ['home'],
      looks: [],
    });
    expect(result).toEqual({ errors: [], pages: ['home'], changes: [remove('old')] });
  });

  it('refuses to add a page the screens do not name, and does not apply it', () => {
    const result = changePages({
      pages: ['home'],
      changes: [add('ghost')],
      known: ['home'],
      looks: [],
    });
    expect(result.errors).toEqual(['cannot add ghost: the screens do not name a page of that name']);
    expect(result.pages).toEqual(['home']);
    expect(result.changes).toEqual([]);
  });

  it('refuses to take off a page with an approved look, which stays on the list', () => {
    const result = changePages({
      pages: ['home'],
      changes: [remove('home')],
      known: ['home'],
      looks: [look('home')],
    });
    expect(result.errors).toEqual([
      'cannot take off home: it has an approved look, and approved looks are always checked',
    ]);
    expect(result.pages).toEqual(['home']);
    expect(result.changes).toEqual([]);
  });

  it('leaves out a change that does not move the list', () => {
    const result = changePages({
      pages: ['home'],
      changes: [add('home'), remove('ghost')],
      known: ['home', 'ghost'],
      looks: [],
    });
    expect(result).toEqual({ errors: [], pages: ['home'], changes: [] });
  });

  it('keeps the page of every approved look on the list, whatever the changes say', () => {
    const result = changePages({
      pages: [],
      changes: [],
      known: ['backlogs'],
      looks: [look('backlogs')],
    });
    expect(result).toEqual({ errors: [], pages: ['backlogs'], changes: [] });
  });
});

describe('pageChangeErrors', () => {
  const checked = { stored: ['home', 'settings'], known: ['home', 'settings'], offered: true };

  it('gives no error when no change is offered', () => {
    const notOffered = { stored: [], known: [], offered: false };
    expect(pageChangeErrors(notOffered, [add('ghost')], [])).toEqual([]);
  });

  it('refuses an unknown added page and a take-off of an approved look', () => {
    expect(pageChangeErrors(checked, [add('ghost'), remove('home')], [look('home')])).toEqual([
      'cannot add ghost: the screens do not name a page of that name',
      'cannot take off home: it has an approved look, and approved looks are always checked',
    ]);
  });

  it('refuses taking off a page the same result draws', () => {
    expect(pageChangeErrors(checked, [remove('settings')], [], ['settings'])).toEqual([
      'cannot take off settings: this result also draws it',
    ]);
  });

  it('gives no error for a change the screens allow', () => {
    expect(pageChangeErrors(checked, [remove('settings')], [])).toEqual([]);
  });
});

describe('pageWrite', () => {
  const checked = { stored: ['home', 'old'], known: ['home', 'settings', 'old'], offered: true };

  it('writes the shorter list when a page is taken off', () => {
    const write = pageWrite(checked, [remove('old')], []);
    expect(write.outputs).toEqual([expect.objectContaining({ value: ['home'] })]);
    expect(write.changes).toEqual([remove('old')]);
  });

  it('writes an add with a take-off of equal length, since the content differs', () => {
    const write = pageWrite(checked, [add('settings'), remove('old')], []);
    expect(write.outputs).toEqual([expect.objectContaining({ value: ['home', 'settings'] })]);
    expect(write.changes).toEqual([add('settings'), remove('old')]);
  });

  it('writes nothing when the list is unchanged', () => {
    expect(pageWrite(checked, [add('home')], [])).toEqual({ outputs: [], changes: [] });
  });

  it('applies no change when none is offered', () => {
    const notOffered = { ...checked, offered: false };
    expect(pageWrite(notOffered, [remove('old')], [])).toEqual({ outputs: [], changes: [] });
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
