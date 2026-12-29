import { describe, expect, it } from 'vitest';
import type { RunSummary } from '@contract/api';
import { panelOrder } from './panel-order';
import { epicOfThree, listRun } from './run-list.spec-helpers';

const MAIN = { name: 'main', milestone: 1 };
const OTHER = { name: 'other', milestone: 1 };
const asking: Partial<RunSummary> = {
  status: 'waiting',
  state: 'waiting',
  stateReason: { code: 'NEEDS_ANSWERS', message: 'Questions are open' },
};

function run(key: string, createdAt: string, overrides: Partial<RunSummary> = {}): RunSummary {
  return listRun({ key, name: key, createdAt, backlog: MAIN, ...overrides });
}

describe('panelOrder', () => {
  it('keeps the runs of the selected backlog and drops the runs of another backlog or of none', () => {
    const runs = [
      run('mine', '2026-11-12T09:00:00.000Z'),
      run('theirs', '2026-11-12T09:00:00.000Z', { backlog: OTHER }),
      run('none', '2026-11-12T09:00:00.000Z', { backlog: undefined }),
    ];

    expect(panelOrder(runs, 'main').tops.map((top) => top.key)).toEqual(['mine']);
  });

  it('lists the epic of a part picked while the part loads: the part row holds no backlog, so the epic is the one narrowed', () => {
    const runs = [
      run('epic', '2026-11-12T09:00:00.000Z'),
      listRun({ key: 'epic-1', name: 'epic-1', parentKey: 'epic', backlog: undefined }),
    ];

    expect(panelOrder(runs, 'main').tops.map((top) => top.key)).toEqual(['epic']);
  });

  it('shows no run when no backlog is selected', () => {
    expect(panelOrder([run('mine', '2026-11-12T09:00:00.000Z')], null).tops).toEqual([]);
  });

  it('puts the runs that wait for a person first, then the newest start first', () => {
    const runs = [
      run('old', '2026-11-10T09:00:00.000Z'),
      run('new', '2026-11-12T09:00:00.000Z'),
      run('old-asking', '2026-11-09T09:00:00.000Z', asking),
      run('new-asking', '2026-11-11T09:00:00.000Z', asking),
    ];

    expect(panelOrder(runs, 'main').tops.map((top) => top.key)).toEqual(['new-asking', 'old-asking', 'new', 'old']);
  });

  it('keeps an epic with its subtasks and leaves the input as it was', () => {
    const { parent, merged, running } = epicOfThree();
    // Live subtask runs carry no backlog of their own; only the epic's top run does.
    const runs = [{ ...parent, backlog: MAIN }, { ...merged, backlog: undefined }, { ...running, backlog: undefined }];
    const before = runs.map((item) => item.key);

    const { tops, children } = panelOrder(runs, 'main');

    expect(tops.map((top) => top.key)).toEqual([parent.key]);
    expect(children.get(parent.key)?.map((task) => task.key)).toEqual([merged.key, running.key]);
    expect(runs.map((item) => item.key)).toEqual(before);
  });
});
