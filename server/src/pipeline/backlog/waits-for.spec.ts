import type { SubtaskStatus } from '../../contract/steps/subtask';
import { waitsForOf } from './waits-for';

const statuses: Record<string, SubtaskStatus> = {
  open: 'running',
  done: 'merged',
  skipped: 'skipped',
  next: 'waiting',
};

describe('waitsForOf', () => {
  const statusOf = (slug: string) => statuses[slug];

  it('gives the first dependency that is not settled', () => {
    expect(waitsForOf(['done', 'next', 'open'], statusOf)).toBe('next');
  });

  it('skips a merged or skipped dependency', () => {
    expect(waitsForOf(['done', 'skipped'], statusOf)).toBeNull();
  });

  it('skips a slug whose task is not known', () => {
    expect(waitsForOf(['ghost', 'open'], statusOf)).toBe('open');
  });

  it('gives null for a task with no dependency', () => {
    expect(waitsForOf([], statusOf)).toBeNull();
  });
});
