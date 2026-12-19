import { describe, expect, it } from 'vitest';
import type { MilestoneStatus } from '@contract/backlog/backlog';
import { milestoneIcon } from './milestone-icon';

describe('milestoneIcon', () => {
  it.each([
    ['active', 'working'],
    ['accepted', 'merged'],
    ['queued', 'not-started'],
    ['proposed', 'not-started'],
  ] as [MilestoneStatus, string][])('draws a %s milestone as %s', (status, icon) => {
    expect(milestoneIcon(status)).toBe(icon);
  });
});
