import { BadRequestException, ConflictException } from '@nestjs/common';
import {
  givesDependsOnly,
  checkNewSlugs,
  checkNotSettled,
  checkNotStartedForChange,
  checkNotStartedForDelete,
  checkRunnable,
  checkSlug,
  checkTasks,
  isStarted,
  milestoneDeleteRefusal,
  type CheckedTask,
  type TaskScope,
} from './task-rules';

const SCOPE: TaskScope = {
  repositories: ['web', 'server'],
  readOnly: [],
  others: [{ slug: 'base', depends: [] }],
};

const LOCKED: TaskScope = { ...SCOPE, readOnly: ['server'] };

function task(overrides: Partial<CheckedTask> = {}): CheckedTask {
  return {
    slug: 'one',
    repositories: ['web'],
    depends: [],
    fixesMain: null,
    tunesChecks: null,
    files: [],
    ...overrides,
  };
}

describe('task rules', () => {
  it('knows a change that gives the depends of a task alone', () => {
    expect(givesDependsOnly({ depends: ['base', 'fix'] })).toBe(true);
    expect(givesDependsOnly({ depends: ['fix'] })).toBe(true);
    expect(givesDependsOnly({ depends: [] })).toBe(true);
    expect(givesDependsOnly({ depends: ['fix'], expectedRevision: 2 })).toBe(true);
    expect(givesDependsOnly({ title: 'New' })).toBe(false);
    expect(givesDependsOnly({ depends: ['fix'], title: 'New' })).toBe(false);
    expect(givesDependsOnly({ depends: ['fix'], files: ['a.ts'] })).toBe(false);
    expect(givesDependsOnly({ depends: ['fix'], position: 0 })).toBe(false);
    expect(givesDependsOnly({ depends: ['fix'], milestone: 1 })).toBe(false);
  });

  it('takes a lowercase slug and refuses any other', () => {
    expect(checkSlug('add-login-2')).toBe('add-login-2');
    for (const slug of ['Add', '2fast', 'a b', '', 'x'.repeat(40), 7]) {
      expect(() => checkSlug(slug)).toThrow(BadRequestException);
    }
  });

  it('refuses a slug that is taken or repeated in the batch', () => {
    expect(checkNewSlugs(['a', 'b'], ['c'])).toEqual(['a', 'b']);
    expect(() => checkNewSlugs(['a'], ['a'])).toThrow(ConflictException);
    expect(() => checkNewSlugs(['a', 'a'], [])).toThrow(ConflictException);
  });

  it('holds task repositories to the scope', () => {
    expect(() => checkTasks([task({ repositories: ['web', 'server'] })], SCOPE)).not.toThrow();
    expect(() => checkTasks([task({ repositories: ['docs'] })], SCOPE)).toThrow('docs is not in the scope');
  });

  it('wants depends to name existing tasks or batch tasks', () => {
    expect(() => checkTasks([task({ depends: ['base'] })], SCOPE)).not.toThrow();
    expect(() => checkTasks([task(), task({ slug: 'two', depends: ['one'] })], SCOPE)).not.toThrow();
    expect(() => checkTasks([task({ depends: ['ghost'] })], SCOPE)).toThrow('ghost is not a task of the backlog');
  });

  it('refuses a dependency cycle, also through an existing task', () => {
    expect(() => checkTasks([task({ depends: ['one'] })], SCOPE)).toThrow('circle');
    expect(() => checkTasks([task({ slug: 'a', depends: ['b'] }), task({ slug: 'b', depends: ['a'] })], SCOPE)).toThrow(
      'circle',
    );
    const scope = { ...SCOPE, others: [{ slug: 'base', depends: ['one'] }] };
    expect(() => checkTasks([task({ depends: ['base'] })], scope)).toThrow('circle');
  });

  it('wants fixes_main among the task repositories', () => {
    expect(() => checkTasks([task({ fixesMain: 'web' })], SCOPE)).not.toThrow();
    expect(() => checkTasks([task({ fixesMain: 'server' })], SCOPE)).toThrow('not one of its repositories');
  });

  it('wants tunes_checks among the task repositories', () => {
    expect(() => checkTasks([task({ tunesChecks: 'web' })], SCOPE)).not.toThrow();
    expect(() => checkTasks([task({ tunesChecks: 'server' })], SCOPE)).toThrow('not one of its repositories');
  });

  it('refuses a task whose repositories are all read only, and takes one written repository beside them', () => {
    expect(() => checkTasks([task({ repositories: ['server'] })], LOCKED)).toThrow(
      'one needs a repository that is not read only',
    );
    expect(() => checkTasks([task({ repositories: ['web', 'server'] })], LOCKED)).not.toThrow();
    expect(() =>
      checkRunnable({ ...task({ repositories: ['server'] }), milestoneId: 3, runNow: false }, ['server']),
    ).toThrow('one needs a repository that is not read only');
    expect(() =>
      checkRunnable({ ...task({ repositories: ['web'] }), milestoneId: 3, runNow: false }, ['server']),
    ).not.toThrow();
  });

  it('refuses a fixes_main or tunes_checks repository that is read only', () => {
    const both = ['web', 'server'];
    expect(() => checkTasks([task({ repositories: both, fixesMain: 'server' })], LOCKED)).toThrow(
      'one: server is read only',
    );
    expect(() => checkTasks([task({ repositories: both, tunesChecks: 'server' })], LOCKED)).toThrow(
      'one: server is read only',
    );
    expect(() => checkTasks([task({ repositories: both, fixesMain: 'web' })], LOCKED)).not.toThrow();
  });

  it('refuses a file that its prefix names in a read only repository, and not a file with no prefix', () => {
    const both = ['web', 'server'];
    expect(() => checkTasks([task({ repositories: both, files: ['server/src/a.ts'] })], LOCKED)).toThrow(
      'one: server/src/a.ts is in server, which is read only',
    );
    expect(() => checkTasks([task({ repositories: both, files: ['web/a.ts', 'shared.ts'] })], LOCKED)).not.toThrow();
  });

  it('says a task has started when it has a run key, and where its changes go', () => {
    expect(isStarted({ runKey: 'one-1' })).toBe(true);
    expect(isStarted({ runKey: null })).toBe(false);
    expect(() => checkNotStartedForChange({ slug: 'one', runKey: 'k' })).toThrow(
      'one has started: its run takes changes through its own planner',
    );
    expect(() => checkNotStartedForDelete({ slug: 'one', runKey: 'k' })).toThrow('one has started: skip it instead');
    expect(() => checkNotStartedForChange({ slug: 'one', runKey: null })).not.toThrow();
    expect(() => checkNotSettled({ slug: 'one', status: 'merged' })).toThrow(ConflictException);
    expect(() => checkNotSettled({ slug: 'one', status: 'running' })).not.toThrow();
  });
});

describe('task rules through dependencies', () => {
  const scope: TaskScope = { repositories: ['web'], readOnly: [], others: [] };
  const a = task({ slug: 'a', depends: ['b'] });
  const b = task({ slug: 'b', depends: ['a'] });

  it('refuses a dependency cycle, with the cycle named', () => {
    const circle = 'the tasks depend on each other in a circle: a -> b -> a';
    expect(() => checkTasks([a, b], scope)).toThrow(circle);
    expect(() => checkTasks([b], { ...scope, others: [a] })).toThrow(circle);
  });

  it('ignores settled tasks when it looks for a cycle', () => {
    const merged = { status: 'merged' as const };
    const others = [
      { slug: 'setup-db', depends: [], ...merged },
      { slug: 'api', depends: ['setup-db'], ...merged },
    ];
    expect(() => checkTasks([task({ slug: 'db-index', depends: ['api'] })], { ...scope, others })).not.toThrow();
  });
});

describe('milestoneDeleteRefusal', () => {
  const queued = { id: 3, number: 3, status: 'queued' as const };
  const row = (slug: string, milestoneId: number | null, extra: Record<string, unknown> = {}) => ({
    slug,
    milestoneId,
    runKey: null,
    depends: [],
    ...extra,
  });

  it('refuses an accepted milestone and names its status, and allows the active one with no started task', () => {
    expect(milestoneDeleteRefusal({ ...queued, status: 'accepted' }, [])).toBe(
      'M3 is accepted: an accepted milestone cannot be deleted',
    );
    expect(milestoneDeleteRefusal({ ...queued, status: 'active' }, [row('idle', 3)])).toBeNull();
    expect(milestoneDeleteRefusal({ ...queued, status: 'active' }, [row('begun', 3, { runKey: 'begun-1' })])).toBe(
      'M3 cannot be deleted: begun has started',
    );
  });

  it('names the first task of the milestone that has started', () => {
    const tasks = [row('idle', 3), row('begun', 3, { runKey: 'begun-1' })];
    expect(milestoneDeleteRefusal(queued, tasks)).toBe('M3 cannot be deleted: begun has started');
  });

  it('names a task outside the milestone, or of none, that declares a dependency on one of its tasks', () => {
    expect(milestoneDeleteRefusal(queued, [row('mine', 3), row('later', 4, { depends: ['mine'] })])).toBe(
      'M3 cannot be deleted: later depends on mine',
    );
    expect(milestoneDeleteRefusal(queued, [row('mine', 3), row('loose', null, { depends: ['mine'] })])).toBe(
      'M3 cannot be deleted: loose depends on mine',
    );
  });

  it('lets a milestone go when only a chained edge or a task of its own depends on its tasks', () => {
    const chained = row('later', 4, { depends: ['mine'], chained: ['mine'] });
    expect(milestoneDeleteRefusal(queued, [row('mine', 3), chained])).toBeNull();
    expect(milestoneDeleteRefusal(queued, [row('mine', 3), row('inside', 3, { depends: ['mine'] })])).toBeNull();
  });
});
