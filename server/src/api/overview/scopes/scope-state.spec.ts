import type { ReadinessItem } from '../../../contract/views/readiness';
import { taskRow } from '../milestones/task-rows.spec-helpers';
import { runRow, WAITS_FOR_YOU } from './run-rows.spec-helpers';
import { mainOf, stateOf } from './scope-state';

const FAILING: ReadinessItem = {
  id: 'docker',
  status: 'fail',
  line: 'Docker is not running',
  short: 'Docker is down',
  action: 'Start Docker',
};

describe('stateOf', () => {
  it('is blocked by a failing readiness item, whatever else holds', () => {
    const rows = [taskRow(1, 'blocked', { taskNote: 'needs a key' })];
    const runs = [runRow('a', WAITS_FOR_YOU)];
    expect(stateOf({ rows, runs, readiness: [{ ...FAILING, id: 'disk', status: 'warn' }, FAILING] })).toEqual({
      kind: 'blocked',
      why: 'Docker is down',
    });
  });

  it('is blocked by a blocked task, with its note, else with its title', () => {
    const runs = [runRow('run-2', { title: 'Add search' })];
    expect(stateOf({ rows: [taskRow(1, 'blocked', { taskNote: 'needs a key' })], runs, readiness: [] })).toEqual({
      kind: 'blocked',
      why: 'needs a key',
    });
    expect(stateOf({ rows: [taskRow(2, 'blocked')], runs, readiness: [] })).toEqual({
      kind: 'blocked',
      why: 'Add search is blocked',
    });
  });

  it('counts the runs that wait for a person', () => {
    const runs = [runRow('a', WAITS_FOR_YOU), runRow('b', WAITS_FOR_YOU), runRow('c')];
    expect(stateOf({ rows: [taskRow(1, 'running')], runs, readiness: [] })).toEqual({ kind: 'waits', count: 2 });
  });

  it('is moving when nothing is blocked and nothing waits', () => {
    expect(
      stateOf({ rows: [taskRow(1, 'merged')], runs: [runRow('a')], readiness: [{ ...FAILING, status: 'ok' }] }),
    ).toEqual({
      kind: 'moving',
    });
  });
});

describe('mainOf', () => {
  const repositories = [
    { backlogId: 1, name: 'web' },
    { backlogId: 1, name: 'api' },
    { backlogId: 1, name: 'docs' },
    { backlogId: 2, name: 'web' },
  ];

  it('names the red repositories', () => {
    const events = [
      { backlogId: 1, repository: 'web', kind: 'main-red' as const },
      { backlogId: 1, repository: 'api', kind: 'main-green' as const },
      { backlogId: 2, repository: 'web', kind: 'main-green' as const },
    ];
    expect(mainOf(repositories, events)).toEqual({ repositories: 4, red: ['web'] });
  });

  it('gives no red before the first main event', () => {
    expect(mainOf(repositories, [])).toEqual({ repositories: 4, red: [] });
  });

  it('gives no red when the latest event of a repository is green after red', () => {
    const events = [{ backlogId: 1, repository: 'web', kind: 'main-green' as const }];
    expect(mainOf(repositories, events)).toEqual({ repositories: 4, red: [] });
  });
});
