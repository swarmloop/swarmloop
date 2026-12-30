import { PLAN_CHAT_KIND, type PlanRevision } from '../../../contract/backlog/plan-chat';
import { planChanges, planChangesOf } from './plan-changes';
import { buildRevision } from './plan-revision';

const revision = (version: number, extra: Partial<PlanRevision> = {}): PlanRevision => ({
  version,
  reason: `reason ${version}`,
  summary: 'Added 1 item',
  added: [],
  changed: [],
  dropped: [],
  at: '2026-01-01T00:00:00.000Z',
  ...extra,
});

describe('planChanges', () => {
  it('names the reason and what each revision added, changed and dropped', () => {
    const section = planChanges([
      revision(2, {
        reason: 'Also keep the old rows',
        added: ['keep rows'],
        changed: ['index'],
        dropped: ['old'],
      }),
    ]);
    expect(section).toEqual({
      heading: 'Plan changes',
      body: ['Plan v2: Also keep the old rows', '  added: keep rows', '  changed: index', '  dropped: old'].join('\n'),
    });
  });

  it('says how many lines of a long reason are cut and where the whole is', () => {
    const section = planChanges([revision(2, { reason: 'Also keep the old rows\nsecond line\nthird line' })]);
    expect(section?.body).toBe(
      'Plan v2: Also keep the old rows (2 more lines cut; the whole is in the conversation of the run)',
    );
  });

  it('shows a few lines of each kind and counts the rest', () => {
    const section = planChanges([revision(2, { added: ['a', 'b', 'c', 'd', 'e'] })]);
    expect(section?.body).toContain('added: c');
    expect(section?.body).not.toContain('added: d');
    expect(section?.body).toContain('added: and 2 more (the whole is in the conversation of the run)');
  });

  it('shows a page-only revision with the page taken off and its reason', () => {
    const items = ['keep the rows'];
    const built = buildRevision({
      before: items,
      after: items,
      reason: 'Take the home page off',
      known: [],
      pages: [{ page: 'home', action: 'remove', reason: 'the screens no longer name it' }],
      at: '2026-01-01T00:00:00.000Z',
    });
    expect(built.summary).toBe('Took off 1 page');
    expect(planChanges([built])?.body).toBe(
      ['Plan v2: Take the home page off', '  page taken off the checks: home: the screens no longer name it'].join(
        '\n',
      ),
    );
  });

  it('lists every page change uncut, with a multi-line reason, and counts both kinds in the summary', () => {
    const built = buildRevision({
      before: [],
      after: [],
      reason: 'Check the settings page too',
      known: [],
      pages: [
        { page: 'settings', action: 'add', reason: 'the brief asks for it' },
        { page: 'backlogs', action: 'add', reason: 'a look is approved for it' },
        { page: 'home', action: 'remove', reason: 'line one\nline two' },
        { page: 'old', action: 'remove', reason: 'the screens no longer name it' },
      ],
      at: '2026-01-01T00:00:00.000Z',
    });
    expect(built.summary).toBe('Added 2 pages, took off 2 pages');
    const body = planChanges([built])?.body ?? '';
    expect(body).toContain('  page added to the checks: settings: the brief asks for it');
    expect(body).toContain('  page added to the checks: backlogs: a look is approved for it');
    expect(body).toContain('  page taken off the checks: home: line one\nline two');
    expect(body).toContain('  page taken off the checks: old: the screens no longer name it');
    expect(body).not.toContain('more');
  });

  it('gives no section for a run whose plan never changed', () => {
    expect(planChanges([])).toBeNull();
    expect(planChanges([revision(1)])).toBeNull();
    expect(planChangesOf([])).toBeNull();
  });

  it('reads the revisions from the newest plan chat of the stored documents', () => {
    const older = JSON.stringify({ entries: [], revisions: [] });
    const newer = JSON.stringify({ entries: [], revisions: [revision(2, { added: ['x'] })] });
    const section = planChangesOf([
      { kind: PLAN_CHAT_KIND, body: older },
      { kind: PLAN_CHAT_KIND, body: newer },
      { kind: 'other', body: '' },
    ]);
    expect(section?.body).toContain('Plan v2: reason 2');
  });
});
