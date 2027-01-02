import { BadRequestException, ConflictException } from '@nestjs/common';
import type { MilestoneStatus } from '../../../contract/backlog/backlog';
import {
  checkMilestoneOrder,
  checkRepositories,
  checkTransition,
  orderByQueue,
  endOfQueue,
  keepOneActiveMilestone,
} from './rules';

describe('backlog rules', () => {
  it('keeps repositories that are checkout projects and refuses the rest', () => {
    expect(checkRepositories(['web', 'web', 'server'], ['web', 'server'])).toEqual(['web', 'server']);
    expect(() => checkRepositories(['other'], ['web'])).toThrow('other is not a checkout project');
    expect(() => checkRepositories([], ['web'])).toThrow(BadRequestException);
    expect(() => checkRepositories('web', ['web'])).toThrow(BadRequestException);
  });

  it('allows only the milestone transitions of the flow', () => {
    expect(checkTransition('queued', 'active')).toBe('active');
    expect(checkTransition('active', 'accepted')).toBe('accepted');
    expect(checkTransition('active', 'queued')).toBe('queued');
    for (const [from, to] of [
      ['queued', 'accepted'],
      ['accepted', 'active'],
      ['accepted', 'queued'],
    ] as const) {
      expect(() => checkTransition(from, to)).toThrow(ConflictException);
    }
  });

  const milestone = (id: number, status: MilestoneStatus, queuedAfterId: number | null = null) => ({
    id,
    number: id,
    status,
    queuedAfterId,
  });

  it('orders a group by its links, starts a chain where a link leaves the group and cuts a cycle', () => {
    const group = [
      milestone(1, 'queued', 9),
      milestone(2, 'queued', 3),
      milestone(3, 'queued', 1),
      milestone(4, 'queued'),
    ];
    expect(orderByQueue(group).map(({ id }) => id)).toEqual([1, 3, 2, 4]);
    const cycle = [milestone(1, 'queued', 2), milestone(2, 'queued', 1)];
    expect(orderByQueue(cycle).map(({ id }) => id)).toEqual([1, 2]);
  });

  describe('keepOneActiveMilestone', () => {
    const keep = (milestones: ReturnType<typeof milestone>[], withTask: number[]) =>
      keepOneActiveMilestone(milestones, new Set(withTask));

    it('passes over an empty head: the first queued milestone with a task becomes active and the empty one waits behind it', () => {
      expect(keep([milestone(1, 'queued'), milestone(2, 'queued', 1)], [2])).toEqual([
        { id: 2, status: 'active', queuedAfterId: null },
        { id: 1, status: 'queued', queuedAfterId: 2 },
      ]);
    });

    it('moves nothing when the empty milestones of the queue have no task and none is active', () => {
      expect(keep([milestone(1, 'queued'), milestone(2, 'queued', 1)], [])).toEqual([]);
    });

    it('keeps the active milestone when the first task of an empty queued one comes later', () => {
      const milestones = [milestone(1, 'active'), milestone(2, 'queued', 1)];
      expect(keep(milestones, [1])).toEqual([]);
      expect(keep(milestones, [1, 2])).toEqual([]);
    });

    it('puts an active milestone with no task back first in the queue and starts the next one with a task', () => {
      const milestones = [milestone(1, 'active'), milestone(2, 'queued', 1), milestone(3, 'queued', 2)];
      expect(keep(milestones, [2, 3])).toEqual([
        { id: 2, status: 'active', queuedAfterId: null },
        { id: 1, status: 'queued', queuedAfterId: 2 },
        { id: 3, status: 'queued', queuedAfterId: 1 },
      ]);
    });

    it('leaves no milestone active when none has a task', () => {
      expect(keep([milestone(1, 'active'), milestone(2, 'queued', 1)], [])).toEqual([
        { id: 1, status: 'queued', queuedAfterId: null },
      ]);
    });

    it('makes a queued milestone whose tasks have all merged active', () => {
      expect(keep([milestone(1, 'accepted'), milestone(2, 'queued', 1)], [2])).toEqual([
        { id: 2, status: 'active', queuedAfterId: null },
      ]);
    });

    it('queues the later of two active milestones behind the chain in number order', () => {
      const milestones = [
        milestone(1, 'active'),
        milestone(2, 'queued', 1),
        milestone(4, 'active'),
        milestone(3, 'active'),
      ];
      expect(keep(milestones, [1, 2, 3, 4])).toEqual([
        { id: 3, status: 'queued', queuedAfterId: 2 },
        { id: 4, status: 'queued', queuedAfterId: 3 },
      ]);
    });

    it('makes one chain of two active milestones that each have a queue', () => {
      const milestones = [
        milestone(1, 'active'),
        milestone(2, 'active'),
        milestone(3, 'queued', 1),
        milestone(4, 'queued', 2),
      ];
      expect(keep(milestones, [1, 2, 3, 4])).toEqual([{ id: 2, status: 'queued', queuedAfterId: 3 }]);
    });

    it('queues a third active milestone behind the end of the second one’s chain', () => {
      const milestones = [
        milestone(1, 'active'),
        milestone(2, 'active'),
        milestone(3, 'active'),
        milestone(4, 'queued', 2),
      ];
      expect(keep(milestones, [1, 2, 3, 4])).toEqual([
        { id: 2, status: 'queued', queuedAfterId: 1 },
        { id: 3, status: 'queued', queuedAfterId: 4 },
      ]);
    });
  });

  it('puts a new milestone behind the last one that is not accepted', () => {
    expect(endOfQueue([milestone(1, 'accepted'), milestone(2, 'active'), milestone(3, 'queued', 2)])).toBe(3);
    expect(endOfQueue([milestone(1, 'accepted')])).toBeNull();
  });

  describe('checkMilestoneOrder', () => {
    type Extra = { chained?: string[]; status?: 'merged' | 'skipped' };
    const task = (slug: string, milestoneId: number | null, depends: string[] = [], extra: Extra = {}) => ({
      slug,
      milestoneId,
      depends,
      chained: extra.chained ?? [],
      status: extra.status ?? ('pending' as const),
    });

    it('refuses a queue that puts a milestone ahead of a queued one its task needs, with the sentence that names it', () => {
      const milestones = [milestone(1, 'queued', 2), milestone(2, 'queued')];
      expect(() => checkMilestoneOrder(milestones, [task('one', 1), task('two', 2, ['one'])], [2])).toThrow(
        "M2 cannot come before M1 in the queue: it needs M1's unfinished tasks",
      );
    });

    it('refuses a need on a milestone queued behind it', () => {
      const milestones = [milestone(1, 'active'), milestone(2, 'queued', 1), milestone(3, 'queued', 2)];
      expect(() => checkMilestoneOrder(milestones, [task('two', 2, ['three']), task('three', 3)], [2])).toThrow(
        ConflictException,
      );
      expect(() => checkMilestoneOrder(milestones, [task('two', 2, ['three']), task('three', 3)], [2])).toThrow(
        'M2 cannot come before M3',
      );
    });

    it('allows a need on the active milestone, or on one queued before the milestone that needs it', () => {
      const milestones = [milestone(1, 'active'), milestone(2, 'queued', 1), milestone(3, 'queued', 2)];
      expect(() => checkMilestoneOrder(milestones, [task('one', 1), task('two', 2, ['one'])], [2])).not.toThrow();
      expect(() => checkMilestoneOrder(milestones, [task('two', 2), task('three', 3, ['two'])], [3])).not.toThrow();
    });

    it('allows a need that is merged or skipped, and a need that is only a chain edge', () => {
      const milestones = [milestone(1, 'queued'), milestone(2, 'queued', 1)];
      for (const status of ['merged', 'skipped'] as const) {
        const tasks = [task('one', 1, [], { status }), task('two', 2, ['one'])];
        expect(() => checkMilestoneOrder(milestones, tasks, [2])).not.toThrow();
      }
      const chained = [task('one', 1), task('two', 2, ['one'], { chained: ['one'] })];
      expect(() => checkMilestoneOrder(milestones, chained, [2])).not.toThrow();
    });

    it('with the tasks as they were, refuses only a break the write makes', () => {
      const milestones = [milestone(1, 'active'), milestone(2, 'queued', 1), milestone(3, 'queued', 2)];
      const before = [task('x', 2, ['y']), task('y', 3), task('p', 3), task('q', 2)];
      const after = [...before.slice(0, 2), task('p', 3, ['q']), task('q', 2)];
      expect(() => checkMilestoneOrder(milestones, before, [2, 3])).toThrow('M2 cannot come before M3');
      expect(() => checkMilestoneOrder(milestones, before, [2, 3], before)).not.toThrow();
      expect(() => checkMilestoneOrder(milestones, after, [2, 3], before)).not.toThrow();
      const worse = [
        ...before.slice(0, 2),
        task('p', 3, ['q']),
        task('q', 1, [], {}),
        task('z', 1, ['r']),
        task('r', 3),
      ];
      expect(() => checkMilestoneOrder(milestones, worse, [1, 2, 3], before)).toThrow('M1 cannot come before M3');
    });
  });
});
