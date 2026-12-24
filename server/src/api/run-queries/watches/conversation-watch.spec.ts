import type { PlanChatLog } from '../../../contract/backlog/plan-chat';
import type { ListedRun } from '../../../history/runs/reads/listed-runs';
import type { LiveChange } from '../../../live/change';
import { LiveWatches } from '../../../live/watch-registry';
import type { ConversationSources } from '../page-views';
import { conversationWatch } from './conversation-watch';
import { recordedDocuments, storedDocument } from './part-watch.spec-helpers';

const QUESTION = { kind: 'question' as const, id: 'Which store?', label: 'Which store?', answer: '' };

const chat = (...texts: string[]) =>
  JSON.stringify({
    entries: texts.map((text, index) => ({
      key: `message-${index}`,
      role: 'person',
      text,
      at: `2026-01-01T00:00:0${index}.000Z`,
      state: 'taken',
    })),
    revisions: [],
  } satisfies PlanChatLog);

function setup() {
  const asked: string[] = [];
  const stored = [storedDocument(1, 'plan_chat', chat('first'))];
  const run = { id: 7, key: 'run-1', currentStep: 'plan', workspace: 'present' } as ListedRun;
  const now = { items: [] as unknown[], parentKey: undefined as string | undefined, replying: false };
  const stateOf = async () => {
    asked.push('state');
    return {
      open: now.items,
      state: { state: 'working', stateReason: null, outcome: null },
    } as unknown as ConversationSources['state'];
  };
  const watches = new LiveWatches();
  watches.define(
    'conversation',
    conversationWatch({
      conversation: async () => {
        asked.push('first');
        return { run, documents: [...stored], state: await stateOf(), parentKey: now.parentKey };
      },
      documents: recordedDocuments(stored, asked),
      listedRow: async () => {
        asked.push('run');
        return run;
      },
      stateOf,
      parentKeyOf: async () => {
        asked.push('parent');
        return now.parentKey;
      },
      replying: () => now.replying,
    }),
  );
  const told: Array<{ key: string; part: unknown }> = [];
  watches.connect({
    id: 'a',
    login: null,
    emit: (_event, payload) => void told.push(payload as (typeof told)[number]),
  });
  return { watches, told, asked, stored, now };
}

const document = (key: string, kind: string, id?: number): LiveChange => ({
  kind: 'document',
  key,
  document: kind,
  id,
});
const runChange = (key: string, columns: string[]): LiveChange => ({ kind: 'run', key, columns });

describe('the conversation watch', () => {
  it('sends the whole conversation first, under the run key', async () => {
    const { watches, told, asked } = setup();
    await watches.watch('a', 'conversation', 'run-1');
    expect(told).toHaveLength(1);
    expect(told[0]).toMatchObject({
      key: 'run-1',
      part: { view: { composer: 'plan', replying: false, entries: [{ text: 'first' }], questions: [] } },
    });
    expect(asked).toEqual(['first', 'state']);
  });

  it('reads only the plan chat by its id after it changes, works no state out and sends only its keys', async () => {
    const { watches, told, asked, stored } = setup();
    await watches.watch('a', 'conversation', 'run-1');
    asked.length = 0;
    stored.push(storedDocument(2, 'plan_chat', chat('first', 'second')));
    await watches.onBatch([document('run-1', 'plan_chat', 2)], []);
    expect(asked).toEqual(['ids 2']);
    expect(Object.keys((told[1].part as { changed: object }).changed)).toEqual(['entries']);
  });

  it('reads only a question by its id, works the state out again and sends only the keys that changed', async () => {
    const { watches, told, asked, stored, now } = setup();
    await watches.watch('a', 'conversation', 'run-1');
    asked.length = 0;
    stored.push(storedDocument(2, 'questions', '- Which store?'));
    now.items = [QUESTION];
    await watches.onBatch([document('run-1', 'questions', 2)], []);
    expect(asked).toEqual(['ids 2', 'state']);
    expect(told[1].part).toEqual({
      changed: {
        questions: [
          {
            kind: 'question',
            id: 'Which store?',
            text: 'Which store?',
            answer: '',
            askedAt: '2026-01-01T00:00:00.000Z',
          },
        ],
      },
      removed: [],
    });
  });

  it('reads the run row and its parent key after a change of the run, and works the state out again', async () => {
    const { watches, told, asked, now } = setup();
    await watches.watch('a', 'conversation', 'run-1');
    asked.length = 0;
    now.parentKey = 'epic-1';
    await watches.onBatch([runChange('run-1', ['parentRunId'])], []);
    expect(asked).toEqual(['run', 'state', 'parent']);
    expect(told[1].part).toEqual({ changed: { composer: 'subtask', parentKey: 'epic-1' }, removed: [] });
  });

  it('takes whether the planner replies from the turns held in memory on each change', async () => {
    const { watches, told, asked, stored, now } = setup();
    await watches.watch('a', 'conversation', 'run-1');
    asked.length = 0;
    now.replying = true;
    stored.push(storedDocument(2, 'plan_chat', chat('first', 'second')));
    await watches.onBatch([document('run-1', 'plan_chat', 2)], []);
    expect(asked).toEqual(['ids 2']);
    expect(Object.keys((told[1].part as { changed: object }).changed).sort()).toEqual(['entries', 'replying']);
  });

  it('reads nothing for a change of another run or of a document the conversation is not built from', async () => {
    const { watches, told, asked } = setup();
    await watches.watch('a', 'conversation', 'run-1');
    asked.length = 0;
    await watches.onBatch([document('run-2', 'plan_chat', 5), document('run-1', 'requirements', 6)], []);
    expect(asked).toEqual([]);
    expect(told).toHaveLength(1);
  });

  it('reads nothing for a spend-only write of the run, which moves no part of the conversation', async () => {
    const { watches, told, asked } = setup();
    await watches.watch('a', 'conversation', 'run-1');
    asked.length = 0;
    await watches.onBatch([runChange('run-1', ['spentUsd'])], []);
    expect(asked).toEqual([]);
    expect(told).toHaveLength(1);
  });
});
