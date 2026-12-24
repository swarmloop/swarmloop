import type { DocumentEntity } from '../../../history/entities';
import type { LiveChange } from '../../../live/change';
import { LiveWatches } from '../../../live/watch-registry';
import { NO_SOURCES, type PartSources } from '../flow-parts';
import { layDocuments, namedDocuments, partWatch, stateMoves } from './part-watch';
import { recordedDocuments, storedDocument as document } from './part-watch.spec-helpers';

const SOURCES: PartSources = { ...NO_SOURCES, columns: ['state'], latest: ['plan_chat'], every: ['questions'] };

/** The view of the fake sources: the latest plan chat and how many questions were asked. */
interface View {
  chat: string | null;
  questions: number;
  run: string;
}

interface Kept {
  documents: DocumentEntity[];
  run: string;
}

function setup() {
  const stored = [document(1, 'plan_chat', 'chat one'), document(2, 'questions')];
  const asked: string[] = [];
  const documents = recordedDocuments(stored, asked);
  let run = 'first';
  const watches = new LiveWatches();
  watches.define(
    'part',
    partWatch<Kept, View>({
      sources: SOURCES,
      first: async () => {
        asked.push('first');
        return { documents: [...stored], run };
      },
      apply: async (_key, kept, changes) => {
        const ranged = changes.some((change) => change.kind === 'run');
        if (ranged) {
          asked.push('run');
        }
        const named = await namedDocuments(documents, 7, SOURCES, changes);
        return { documents: layDocuments(kept.documents, named, SOURCES), run: ranged ? run : kept.run };
      },
      view: (_key, kept) => ({
        chat: kept.documents.filter((one) => one.kind === 'plan_chat').at(-1)?.body ?? null,
        questions: kept.documents.filter((one) => one.kind === 'questions').length,
        run: kept.run,
      }),
    }),
  );
  const sent: Array<{ part: unknown }> = [];
  watches.connect({ id: 'a', login: null, emit: (_event, payload) => void sent.push(payload as { part: unknown }) });
  return { watches, sent, stored, asked, documents, moveRun: (next: string) => (run = next) };
}

const change = (kind: string, id?: number): LiveChange => ({ kind: 'document', key: 'run-1', document: kind, id });
const runChange: LiveChange = { kind: 'run', key: 'run-1', columns: ['state'] };

describe('a part watch', () => {
  it('sends the whole view first, and a socket that joins gets it with no read', async () => {
    const { watches, sent, asked } = setup();
    await watches.watch('a', 'part', 'run-1');
    const view = { chat: 'chat one', questions: 1, run: 'first' };
    expect(sent).toEqual([{ key: 'run-1', part: { view } }]);
    const joined: unknown[] = [];
    watches.connect({ id: 'b', login: null, emit: (_event, payload) => void joined.push(payload) });
    await watches.watch('b', 'part', 'run-1');
    expect(joined).toEqual([{ key: 'run-1', part: { view } }]);
    expect(asked).toEqual(['first']);
  });

  it('reads only the document a change names by its id, and sends only the keys that differ', async () => {
    const { watches, sent, stored, asked } = setup();
    await watches.watch('a', 'part', 'run-1');
    stored.push(document(3, 'plan_chat', 'chat two'));
    await watches.onBatch([change('plan_chat', 3)], []);
    expect(asked).toEqual(['first', 'ids 3']);
    expect(sent[1]).toEqual({ key: 'run-1', part: { changed: { chat: 'chat two' }, removed: [] } });
  });

  it('adds a document of a kind it keeps every one of, and replaces one of a kind it keeps the latest of', async () => {
    const { watches, sent, stored } = setup();
    await watches.watch('a', 'part', 'run-1');
    stored.push(document(3, 'questions'), document(4, 'plan_chat', 'chat two'));
    await watches.onBatch([change('questions', 3), change('plan_chat', 4)], []);
    expect(sent[1].part).toEqual({ changed: { chat: 'chat two', questions: 2 }, removed: [] });
  });

  it('reads only the kind of a change with no id: the latest of one kind, every document of another', async () => {
    const { watches, stored, asked } = setup();
    await watches.watch('a', 'part', 'run-1');
    stored.push(document(3, 'questions'), document(4, 'plan_chat'));
    await watches.onBatch([change('plan_chat'), change('questions')], []);
    expect(asked).toEqual(['first', 'latest plan_chat', 'every questions']);
  });

  it('keeps what a change laid when it moved nothing the view shows', async () => {
    const { watches, sent, stored } = setup();
    await watches.watch('a', 'part', 'run-1');
    stored.push(document(3, 'questions'));
    await watches.onBatch([change('questions', 3)], []);
    stored.push(document(4, 'plan_chat', 'chat two'));
    await watches.onBatch([change('plan_chat', 4)], []);
    expect(sent[sent.length - 1].part).toEqual({ changed: { chat: 'chat two' }, removed: [] });
    stored.push(document(5, 'questions'));
    await watches.onBatch([change('questions', 5)], []);
    expect(sent[sent.length - 1].part).toEqual({ changed: { questions: 3 }, removed: [] });
  });

  it('sends nothing when the rebuilt view equals the one sent', async () => {
    const { watches, sent, asked } = setup();
    await watches.watch('a', 'part', 'run-1');
    await watches.onBatch([change('plan_chat', 1)], []);
    expect(asked).toEqual(['first', 'ids 1']);
    expect(sent).toHaveLength(1);
  });

  it('reads nothing for a change of another run, of a kind it is not built from or of the spend alone', async () => {
    const { watches, sent, asked } = setup();
    await watches.watch('a', 'part', 'run-1');
    await watches.onBatch(
      [
        { ...change('plan_chat', 3), key: 'run-2' },
        change('requirements', 4),
        { kind: 'run', key: 'run-1', columns: ['spentUsd'] },
      ],
      [],
    );
    expect(asked).toEqual(['first']);
    expect(sent).toHaveLength(1);
  });

  it('lets a change of the run read the run alone', async () => {
    const { watches, sent, asked, moveRun } = setup();
    await watches.watch('a', 'part', 'run-1');
    moveRun('second');
    await watches.onBatch([runChange], []);
    expect(asked).toEqual(['first', 'run']);
    expect(sent[1].part).toEqual({ changed: { run: 'second' }, removed: [] });
  });
});

describe('laying documents', () => {
  it('keeps a newer document of a latest kind over an older one that comes late', () => {
    const held = [document(5, 'plan_chat', 'newer')];
    expect(layDocuments(held, [document(4, 'plan_chat', 'older')], SOURCES)).toEqual(held);
  });

  it('holds a document once however often it is named', () => {
    const held = [document(2, 'questions')];
    expect(
      layDocuments(held, [document(2, 'questions'), document(3, 'questions')], SOURCES).map((one) => one.id),
    ).toEqual([2, 3]);
  });
});

describe('the state of a run', () => {
  it.each<[string, LiveChange[], boolean]>([
    ['a write of the run', [runChange], true],
    ['a document of a kind the open items are read from', [change('questions', 1)], true],
    ['a write of the spend alone', [{ kind: 'run', key: 'run-1', columns: ['spentUsd'] }], false],
    ['another kind of document', [change('plan_chat', 1)], false],
    ['a label', [{ kind: 'label', key: 'run-1' }], false],
  ])('moves for %s: %s', (_name, changes, moves) => {
    expect(stateMoves(changes)).toBe(moves);
  });
});
