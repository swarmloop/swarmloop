import type { LiveChange } from '../../live/change';
import { figureKeysOf, mergeChanged } from './shown-changes';

const run = (key: string, ...columns: string[]): LiveChange => ({ kind: 'run', key, columns });

describe('figureKeysOf', () => {
  it('gives no key for a change that moves no figure', () => {
    const changes: LiveChange[] = [
      run('a', 'agentCalls', 'updatedAt'),
      { kind: 'check', key: 'a', step: 'checks' },
      { kind: 'agent', key: 'a', step: 'implement' },
      { kind: 'document', key: 'a', document: 'plan' },
      { kind: 'review-round', key: 'a', step: 'code-review' },
      { kind: 'label', key: 'a' },
    ];

    expect(figureKeysOf(changes)).toEqual([]);
  });

  it('gives the key of a run change with a figure or status column, a visit, a loop and a removal', () => {
    const changes: LiveChange[] = [
      run('spent', 'spentUsd'),
      { kind: 'visit', key: 'visit', step: 'plan' },
      { kind: 'loop', key: 'loop' },
      { kind: 'removed', key: 'gone' },
    ];

    expect(figureKeysOf(changes)).toEqual(['spent', 'visit', 'loop', 'gone']);
  });

  it('gives a repeated key once', () => {
    expect(figureKeysOf([run('a', 'status'), { kind: 'visit', key: 'a', step: 'plan' }, run('a', 'state')])).toEqual([
      'a',
    ]);
  });
});

describe('mergeChanged', () => {
  it('holds for a merge outcome, state, status, task status or stored estimate column', () => {
    for (const column of ['mergeOutcome', 'state', 'status', 'taskStatus', 'eta']) {
      expect(mergeChanged([run('a', column)])).toBe(true);
    }
  });

  it('holds for a removed run, whose merge is gone', () => {
    expect(mergeChanged([{ kind: 'removed', key: 'a' }])).toBe(true);
  });

  it('does not hold for a spend, a visit or a column that is no merge', () => {
    expect(mergeChanged([run('a', 'spentUsd', 'prompt'), { kind: 'visit', key: 'a', step: 'plan' }])).toBe(false);
  });
});
