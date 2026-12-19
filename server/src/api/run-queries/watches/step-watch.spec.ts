import type { StepView } from '../../../contract/api';
import type { LiveChange } from '../../../live/change';
import { LiveWatches } from '../../../live/watch-registry';
import { stepWatch } from './step-watch';

const QUERY = { key: 'proj-1', step: 'implement' };

function setup() {
  const view = { step: 'implement', visits: [], note: 'a' } as unknown as StepView & { note: string };
  const answer = { current: view as StepView };
  const watches = new LiveWatches();
  watches.define(
    'step',
    stepWatch(() => Promise.resolve(answer.current)),
  );
  const sent: Array<{ part: unknown }> = [];
  watches.connect({ id: 's', login: null, emit: (_event, payload) => void sent.push(payload as { part: unknown }) });
  const change = (next: Partial<StepView>) => {
    answer.current = { ...answer.current, ...next };
  };
  return { watches, sent, change };
}

const visit = (step: string): LiveChange => ({ kind: 'visit', key: QUERY.key, step });

describe('the step watch', () => {
  it('sends the whole step view first', async () => {
    const { watches, sent } = setup();
    await watches.watch('s', 'step', QUERY);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ ...QUERY, part: { view: { step: 'implement' } } });
  });

  it.each<[string, LiveChange]>([
    ['a visit', visit('implement')],
    ['a check', { kind: 'check', key: QUERY.key, step: 'implement' }],
    ['a review round', { kind: 'review-round', key: QUERY.key, step: 'implement' }],
    ['a document', { kind: 'document', key: QUERY.key, document: 'handoff' }],
    ['a run change', { kind: 'run', key: QUERY.key, columns: ['title'] }],
  ])('sends only the changed keys after %s of the step', async (_name, change) => {
    const { watches, sent, change: move } = setup();
    await watches.watch('s', 'step', QUERY);
    move({ note: 'b' } as Partial<StepView>);
    await watches.onBatch([change], []);
    expect(sent).toHaveLength(2);
    expect(sent[1].part).toEqual({ changed: { note: 'b' }, removed: [] });
  });

  it.each<[string, LiveChange]>([
    ['a visit of another step', visit('plan')],
    ['a visit of another run', { kind: 'visit', key: 'proj-2', step: 'implement' }],
    ['a spend of the run', { kind: 'run', key: QUERY.key, columns: ['spentUsd'] }],
    ['an agent change', { kind: 'agent', key: QUERY.key, step: 'implement' }],
  ])('sends nothing after %s', async (_name, change) => {
    const { watches, sent, change: move } = setup();
    await watches.watch('s', 'step', QUERY);
    move({ note: 'b' } as Partial<StepView>);
    await watches.onBatch([change], []);
    expect(sent).toHaveLength(1);
  });

  it('sends nothing when the step view did not change', async () => {
    const { watches, sent } = setup();
    await watches.watch('s', 'step', QUERY);
    await watches.onBatch([visit('implement')], []);
    expect(sent).toHaveLength(1);
  });
});
