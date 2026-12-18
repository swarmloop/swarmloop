import { describe, expect, it } from 'vitest';
import { backlogView, task } from '../../../test/fixtures/backlog-fixtures';
import { sectionTasks } from './section-tasks';

const slugs = (tasks: { slug: string }[]): string[] => tasks.map((item) => item.slug);

describe('sectionTasks', () => {
  it('puts every started task that is not settled in Running', () => {
    const view = backlogView({
      tasks: ['working', 'waiting', 'blocked', 'failed', 'stopped'].map((state, index) =>
        task({ slug: state, position: index, status: 'running', runKey: `run-${state}` }),
      ),
    });

    expect(slugs(sectionTasks(view, 3).running)).toEqual(['working', 'waiting', 'blocked', 'failed', 'stopped']);
    expect(sectionTasks(view, 3).upNext).toEqual([]);
  });

  it('puts tasks that have not started in Up next by milestone then position, milestone-less last', () => {
    const view = backlogView({
      tasks: [
        task({ slug: 'loose', milestone: null, position: 0, status: 'waiting' }),
        task({ slug: 'm4-first', milestone: 4, position: 0, status: 'waiting' }),
        task({ slug: 'm3-second', milestone: 3, position: 1, status: 'waiting' }),
        task({ slug: 'm3-first', milestone: 3, position: 0, status: 'waiting' }),
      ],
    });

    expect(slugs(sectionTasks(view, 'all').upNext)).toEqual(['m3-first', 'm3-second', 'm4-first', 'loose']);
  });

  it('puts merged tasks latest first by mergedAt, then the skipped ones', () => {
    const view = backlogView({
      tasks: [
        task({ slug: 'skipped', status: 'skipped', position: 0 }),
        task({ slug: 'old', status: 'merged', runKey: 'r1', mergedAt: '2026-12-01T10:00:00Z', position: 1 }),
        task({ slug: 'new', status: 'merged', runKey: 'r2', mergedAt: '2026-12-02T10:00:00Z', position: 2 }),
      ],
    });

    const sections = sectionTasks(view, 3);

    expect(slugs(sections.merged)).toEqual(['new', 'old', 'skipped']);
    expect(sections.running).toEqual([]);
    expect(sections.upNext).toEqual([]);
  });

  it('keeps one milestone, or all of them with the tasks that have none', () => {
    const view = backlogView({
      tasks: [
        task({ slug: 'a', milestone: 3, status: 'waiting' }),
        task({ slug: 'b', milestone: 4, status: 'waiting' }),
        task({ slug: 'c', milestone: null, status: 'waiting' }),
      ],
    });

    expect(slugs(sectionTasks(view, 4).upNext)).toEqual(['b']);
    expect(slugs(sectionTasks(view, 'all').upNext)).toEqual(['a', 'b', 'c']);
  });
});
