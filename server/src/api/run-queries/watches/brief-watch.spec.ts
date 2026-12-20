import type { PlanRevision } from '../../../contract/backlog/plan-chat';
import type { RunBriefView } from '../../../contract/views/run-brief';
import type { LiveChange } from '../../../live/change';
import { LiveWatches } from '../../../live/watch-registry';
import { briefWatch } from './brief-watch';

function brief(overrides: Partial<RunBriefView> = {}): RunBriefView {
  return {
    brief: { text: 'Do it', planned: false, instructions: [], task: null, plannerChange: null },
    requirements: null,
    planRevision: null,
    decisions: [],
    ...overrides,
  };
}

const REVISION: PlanRevision = {
  version: 2,
  reason: 'r',
  summary: 's',
  added: [],
  changed: [],
  dropped: [],
  at: 'now',
};
const DECISION = { task: 'Plan', at: null, text: 'x', taskId: '', item: null };

function setup() {
  const answer = { current: brief() };
  const watches = new LiveWatches();
  watches.define(
    'brief',
    briefWatch(async () => answer.current),
  );
  const told: unknown[] = [];
  watches.connect({ id: 'a', login: null, emit: (_event, payload) => told.push(payload) });
  return { answer, watches, told };
}

const document = (key: string, kind: string): LiveChange => ({ kind: 'document', key, document: kind });
const label = (key: string): LiveChange => ({ kind: 'label', key });
const runChange = (key: string, columns: string[]): LiveChange => ({ kind: 'run', key, columns });

describe('the brief watch', () => {
  it('sends the whole brief and plan first, under the run key', async () => {
    const { watches, told } = setup();
    await watches.watch('a', 'brief', 'run-1');
    expect(told).toEqual([{ key: 'run-1', part: { view: brief() } }]);
  });

  it.each([
    ['an instruction', document('run-1', 'instructions:implement'), { brief: { ...brief().brief, text: 'More' } }],
    ['the plan chat', document('run-1', 'plan_chat'), { planRevision: REVISION }],
    ['the contract', document('run-1', 'contract'), { decisions: [DECISION] }],
    ['the subtasks', document('run-1', 'subtasks'), { decisions: [DECISION] }],
    ['the label of the run', label('run-1'), { planRevision: REVISION }],
    ['a change of the prompt', runChange('run-1', ['prompt']), { planRevision: REVISION }],
  ])('sends only the changed keys after %s', async (_name, change, next) => {
    const { answer, watches, told } = setup();
    await watches.watch('a', 'brief', 'run-1');
    answer.current = brief(next);
    await watches.onBatch([change], []);
    expect(told[1]).toEqual({ key: 'run-1', part: { changed: next, removed: [] } });
  });

  it('sends only the requirements key after the requirements document changed', async () => {
    const { answer, watches, told } = setup();
    await watches.watch('a', 'brief', 'run-1');
    const requirements = { title: 'A title' } as RunBriefView['requirements'];
    answer.current = brief({ requirements });
    await watches.onBatch([document('run-1', 'requirements')], []);
    expect(told[1]).toEqual({ key: 'run-1', part: { changed: { requirements }, removed: [] } });
  });

  it('reads nothing for a change of another run', async () => {
    const { answer, watches, told } = setup();
    await watches.watch('a', 'brief', 'run-1');
    answer.current = brief({ decisions: [DECISION] });
    await watches.onBatch([document('run-2', 'contract')], []);
    expect(told).toHaveLength(1);
  });

  it('reads nothing for a write of only what the run spent', async () => {
    const { answer, watches, told } = setup();
    await watches.watch('a', 'brief', 'run-1');
    answer.current = brief({ decisions: [DECISION] });
    await watches.onBatch([runChange('run-1', ['spentUsd'])], []);
    expect(told).toHaveLength(1);
  });
});
