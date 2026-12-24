import type { FlowView } from '../api';
import { newestFrom } from './newest-return';

type Edge = FlowView['returns'][number];

const ci: Edge = { counter: 'pipeline', count: 1, from: 'pipeline', to: 'implement', at: '2026-11-25T09:00:00.000Z' };
const rebase = (to: string, at?: string): Edge => ({
  counter: 'rebase',
  count: 1,
  from: 'pipeline',
  to,
  ...(at ? { at } : {}),
});

describe('newestFrom', () => {
  it('picks a later rebase line over an earlier CI line from the same step', () => {
    expect(newestFrom([ci, rebase('checks', '2026-11-25T10:00:00.000Z')], 'pipeline')?.counter).toBe('rebase');
    expect(newestFrom([rebase('checks', '2026-11-25T08:00:00.000Z'), ci], 'pipeline')?.counter).toBe('pipeline');
  });

  it('gives the first line when none has a time, and nothing for a step with none', () => {
    expect(newestFrom([rebase('checks'), rebase('implement')], 'pipeline')?.to).toBe('checks');
    expect(newestFrom([ci], 'checks')).toBeUndefined();
  });
});
