import type { PageChange } from '../../../contract/backlog/plan-chat';
import type { ApprovedLook } from './approved-looks';
import { changePages } from './page-changes';

const add = (page: string): PageChange => ({ page, action: 'add', reason: `add ${page}` });
const remove = (page: string): PageChange => ({ page, action: 'remove', reason: `take ${page} off` });
const look = (page: string): ApprovedLook => ({ page, scheme: 'light', owner: 'run-1', name: `${page}.png` });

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

  it('refuses to take off a page the result names as an approved look, even with no look held', () => {
    const result = changePages({
      pages: ['home'],
      changes: [remove('home')],
      known: ['home'],
      looks: [],
      pinned: ['home'],
    });
    expect(result.errors).toEqual([
      'cannot take off home: it has an approved look, and approved looks are always checked',
    ]);
    expect(result.pages).toEqual(['home']);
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
