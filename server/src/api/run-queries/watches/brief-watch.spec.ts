import type { PlanRevision } from '../../../contract/backlog/plan-chat';
import type { BacklogEventRecord } from '../../../history/backlog/writers';
import type { RunEntity } from '../../../history/entities';
import type { LiveChange } from '../../../live/change';
import { LiveWatches } from '../../../live/watch-registry';
import type { BriefSources } from '../page-views';
import { briefWatch } from './brief-watch';
import { recordedDocuments, storedDocument } from './part-watch.spec-helpers';

const REVISION: PlanRevision = {
  version: 2,
  reason: 'r',
  summary: 's',
  added: [],
  changed: [],
  dropped: [],
  at: 'now',
};

const planChat = JSON.stringify({ entries: [], revisions: [REVISION] });
const subtasks = JSON.stringify([{ id: 't1', title: 'First', files: [], proof: '', depends: [] }]);
const contract = 'decisions:\n- subtask t1 at 2026-01-01T00:00:00.000Z: chose x\n';
const requirements = (prompt: string) => JSON.stringify({ prompt });

function setup() {
  const asked: string[] = [];
  const stored = [storedDocument(1, 'requirements', requirements('First'))];
  const now = { prompt: 'Do it', label: undefined as { name: string } | undefined, planned: false };
  const runRow = () =>
    ({
      id: 7,
      key: 'run-1',
      prompt: now.prompt,
      state: now.planned ? 'waiting' : 'working',
      stateReason: now.planned ? 'PLANNED' : null,
      taskId: 'task-1',
      taskRevision: 1,
      backlogId: 3,
    }) as unknown as RunEntity;
  const stateOf = async () => {
    asked.push('state');
    return {
      open: [],
      state: { state: now.planned ? 'waiting' : 'working', stateReason: now.planned ? 'PLANNED' : null },
    } as unknown as BriefSources['state'];
  };
  const reads = {
    documents: recordedDocuments(stored, asked),
    runRow: async () => {
      asked.push('run');
      return runRow();
    },
    stateOf,
    labelOf: async () => {
      asked.push('label');
      return now.label as BriefSources['label'];
    },
    descriptionChangeOf: async () => {
      asked.push('change');
      return null as BacklogEventRecord | null;
    },
    brief: async () => {
      asked.push('first');
      return {
        run: runRow(),
        documents: [...stored],
        state: await stateOf(),
        label: now.label as BriefSources['label'],
        change: null,
      };
    },
  };
  const watches = new LiveWatches();
  watches.define('brief', briefWatch(reads));
  const told: Array<{ key: string; part: unknown }> = [];
  watches.connect({
    id: 'a',
    login: null,
    emit: (_event, payload) => void told.push(payload as (typeof told)[number]),
  });
  return { watches, told, asked, stored, now };
}

const document = (kind: string, id: number, key = 'run-1'): LiveChange => ({
  kind: 'document',
  key,
  document: kind,
  id,
});
const label = (key: string): LiveChange => ({ kind: 'label', key });
const runChange = (key: string, columns: string[]): LiveChange => ({ kind: 'run', key, columns });
const changed = (part: unknown) => Object.keys((part as { changed: object }).changed);

describe('the brief watch', () => {
  it('sends the whole brief and plan first, under the run key', async () => {
    const { watches, told } = setup();
    await watches.watch('a', 'brief', 'run-1');
    expect(told).toHaveLength(1);
    expect(told[0]).toMatchObject({
      key: 'run-1',
      part: { view: { brief: { text: 'Do it', planned: false }, planRevision: null, decisions: [] } },
    });
  });

  it('reads an instruction by its id and sends only the brief', async () => {
    const { watches, told, asked, stored } = setup();
    await watches.watch('a', 'brief', 'run-1');
    asked.length = 0;
    stored.push(storedDocument(2, 'instructions:implement', 'Also this'));
    await watches.onBatch([document('instructions:implement', 2)], []);
    expect(asked).toEqual(['ids 2']);
    expect(changed(told[1].part)).toEqual(['brief']);
  });

  it('reads the requirements by their id and sends only the requirements', async () => {
    const { watches, told, asked, stored } = setup();
    await watches.watch('a', 'brief', 'run-1');
    asked.length = 0;
    stored.push(storedDocument(2, 'requirements', requirements('Second')));
    await watches.onBatch([document('requirements', 2)], []);
    expect(asked).toEqual(['ids 2']);
    expect(changed(told[1].part)).toEqual(['requirements']);
  });

  it('sends only the decisions after the contract and only the plan revision after the plan chat', async () => {
    const { watches, told, stored } = setup();
    await watches.watch('a', 'brief', 'run-1');
    stored.push(storedDocument(2, 'subtasks', subtasks), storedDocument(3, 'contract', contract));
    await watches.onBatch([document('subtasks', 2), document('contract', 3)], []);
    expect(changed(told[1].part)).toEqual(['decisions']);
    stored.push(storedDocument(4, 'plan_chat', planChat));
    await watches.onBatch([document('plan_chat', 4)], []);
    expect(changed(told[2].part)).toEqual(['planRevision']);
  });

  it('works the state out again for a document the open items are read from, and not for any other', async () => {
    const { watches, asked, stored } = setup();
    await watches.watch('a', 'brief', 'run-1');
    asked.length = 0;
    stored.push(storedDocument(2, 'plan_chat', planChat), storedDocument(3, 'subtasks', subtasks));
    await watches.onBatch([document('plan_chat', 2)], []);
    expect(asked).toEqual(['ids 2']);
    await watches.onBatch([document('subtasks', 3)], []);
    expect(asked).toEqual(['ids 2', 'ids 3', 'state', 'change']);
  });

  it('reads the label, the run row the task save wrote and the planner change after a change of the label', async () => {
    const { watches, told, asked, now } = setup();
    await watches.watch('a', 'brief', 'run-1');
    asked.length = 0;
    now.label = { name: 'backlog' };
    now.prompt = 'Saved description';
    await watches.onBatch([label('run-1')], []);
    expect(asked).toEqual(['run', 'state', 'label', 'change']);
    expect(told[1].part).toMatchObject({ changed: { brief: { text: 'Saved description' } } });
  });

  it('reads the run row, works the state out again and reads the planner change after a change of the prompt', async () => {
    const { watches, told, asked, now } = setup();
    await watches.watch('a', 'brief', 'run-1');
    asked.length = 0;
    now.prompt = 'Do it better';
    await watches.onBatch([runChange('run-1', ['prompt'])], []);
    expect(asked).toEqual(['run', 'state', 'change']);
    expect(told[1].part).toMatchObject({ changed: { brief: { text: 'Do it better' } } });
  });

  it('reads nothing for a change of another run', async () => {
    const { watches, told, asked } = setup();
    await watches.watch('a', 'brief', 'run-1');
    asked.length = 0;
    await watches.onBatch([document('contract', 9, 'run-2'), label('run-2')], []);
    expect(asked).toEqual([]);
    expect(told).toHaveLength(1);
  });

  it('reads nothing for a write of only what the run spent', async () => {
    const { watches, told, asked } = setup();
    await watches.watch('a', 'brief', 'run-1');
    asked.length = 0;
    await watches.onBatch([runChange('run-1', ['spentUsd'])], []);
    expect(asked).toEqual([]);
    expect(told).toHaveLength(1);
  });
});
