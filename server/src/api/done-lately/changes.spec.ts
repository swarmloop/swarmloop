import type { DoneLatelyItem } from '../../contract/views/overview/done';
import { emptyChange } from '../../live/change';
import { DoneLatelyChanges } from './changes';

const item = (key: string, title = key) => ({ key, title }) as unknown as DoneLatelyItem;
const milestones = (backlog: string, ...numbers: number[]) => ({ ...emptyChange(backlog), milestones: numbers });

describe('DoneLatelyChanges', () => {
  it('has no baseline until the items are reset, an empty list included', () => {
    const changes = new DoneLatelyChanges();
    expect(changes.hasBaseline()).toBe(false);
    changes.reset([], []);
    expect(changes.hasBaseline()).toBe(true);
  });

  it('gives nothing for items equal to the baseline', () => {
    const changes = new DoneLatelyChanges();
    changes.reset([item('a')], []);
    expect(changes.since([item('a')])).toBeNull();
  });

  it('gives only the items that are new or differ, the keys gone and the order, and records them as sent', () => {
    const changes = new DoneLatelyChanges();
    changes.reset([item('a'), item('c')], []);
    const next = [item('b'), item('a', 'renamed')];
    expect(changes.since(next)).toEqual({ changed: next, removed: ['c'], order: ['b', 'a'] });
    expect(changes.since(next)).toBeNull();
    expect(changes.since([item('b'), item('a', 'renamed'), item('d')])).toEqual({
      changed: [item('d')],
      removed: [],
      order: ['b', 'a', 'd'],
    });
  });

  describe('acceptance of milestones', () => {
    const accepted = (numbers: number[]) => jest.fn(async () => numbers);

    it('reads nothing for a backlog change without milestones', async () => {
      const changes = new DoneLatelyChanges();
      changes.reset([], ['web/1']);
      const read = accepted([]);
      expect(await changes.acceptanceMoved([emptyChange('web')], read)).toBe(false);
      expect(read).not.toHaveBeenCalled();
    });

    it('is not moved by a milestone whose acceptance is as it was', async () => {
      const changes = new DoneLatelyChanges();
      changes.reset([], ['web/1']);
      expect(await changes.acceptanceMoved([milestones('web', 1, 2)], accepted([1]))).toBe(false);
    });

    it('is moved when a milestone becomes accepted, once, and when it stops being accepted', async () => {
      const changes = new DoneLatelyChanges();
      changes.reset([], []);
      expect(await changes.acceptanceMoved([milestones('web', 1)], accepted([1]))).toBe(true);
      expect(await changes.acceptanceMoved([milestones('web', 1)], accepted([1]))).toBe(false);
      expect(await changes.acceptanceMoved([milestones('web', 1)], accepted([]))).toBe(true);
    });

    it('asks for the milestones of each backlog change and keeps a backlog apart from another', async () => {
      const changes = new DoneLatelyChanges();
      changes.reset([], ['shop/1']);
      const read = jest.fn(async (backlog: string) => (backlog === 'web' ? [1] : []));
      expect(await changes.acceptanceMoved([milestones('web', 1), milestones('shop', 1)], read)).toBe(true);
      expect(read.mock.calls).toEqual([
        ['web', [1]],
        ['shop', [1]],
      ]);
      expect(await changes.acceptanceMoved([milestones('shop', 1)], accepted([]))).toBe(false);
    });
  });
});
