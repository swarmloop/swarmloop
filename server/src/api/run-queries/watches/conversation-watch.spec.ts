import type { ConversationView } from '../../../contract/backlog/plan-chat';
import type { LiveChange } from '../../../live/change';
import { LiveWatches } from '../../../live/watch-registry';
import { conversationWatch } from './conversation-watch';

function conversation(overrides: Partial<ConversationView> = {}): ConversationView {
  return { composer: 'plan', replying: false, entries: [], revisions: [], questions: [], ...overrides };
}

function setup() {
  const answer = { current: conversation() };
  const watches = new LiveWatches();
  watches.define(
    'conversation',
    conversationWatch(async () => answer.current),
  );
  const told: unknown[] = [];
  watches.connect({ id: 'a', login: null, emit: (_event, payload) => told.push(payload) });
  return { answer, watches, told };
}

const document = (key: string, kind: string): LiveChange => ({ kind: 'document', key, document: kind });
const runChange = (key: string, columns: string[]): LiveChange => ({ kind: 'run', key, columns });

describe('the conversation watch', () => {
  it('sends the whole conversation first, under the run key', async () => {
    const { watches, told } = setup();
    await watches.watch('a', 'conversation', 'run-1');
    expect(told).toEqual([{ key: 'run-1', part: { view: conversation() } }]);
  });

  it.each([
    ['a plan chat', document('run-1', 'plan_chat')],
    ['a question', document('run-1', 'questions')],
    ['a question of a subtask', document('run-1', 'subtask_questions')],
    ['a change of the run state', runChange('run-1', ['state'])],
  ])('sends only the changed keys after %s', async (_name, change) => {
    const { answer, watches, told } = setup();
    await watches.watch('a', 'conversation', 'run-1');
    answer.current = conversation({ replying: true });
    await watches.onBatch([change], []);
    expect(told[1]).toEqual({ key: 'run-1', part: { changed: { replying: true }, removed: [] } });
  });

  it('reads nothing for a change of another run or of a document the conversation is not built from', async () => {
    const { answer, watches, told } = setup();
    await watches.watch('a', 'conversation', 'run-1');
    answer.current = conversation({ replying: true });
    await watches.onBatch([document('run-2', 'plan_chat'), document('run-1', 'requirements')], []);
    expect(told).toHaveLength(1);
  });

  it('reads nothing for a spend-only write of the run, which moves no part of the conversation', async () => {
    const { answer, watches, told } = setup();
    await watches.watch('a', 'conversation', 'run-1');
    answer.current = conversation({ replying: true });
    await watches.onBatch([runChange('run-1', ['spentUsd'])], []);
    expect(told).toHaveLength(1);
  });
});
