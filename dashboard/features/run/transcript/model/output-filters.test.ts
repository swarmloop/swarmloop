import { describe, expect, it } from 'vitest';
import { commandEvents, stepEvent } from '../../../../test/fixtures/step-events';
import { outputCountOf, outputCounts, rowsShown } from './output-filters';
import type { ActionRow, CardRow, FoldedRow, NoteRow } from './action-rows';

const action = (key: string, kind: ActionRow['action']): ActionRow => ({
  row: 'action',
  key,
  action: kind,
  line: key,
  at: '',
  durationMs: 1,
  state: 'ok',
  change: null,
  opens: { type: 'git', reads: 1 },
});
const note = (key: string): NoteRow => ({ row: 'note', key, at: '', text: key, shortened: false });
const card: CardRow = {
  row: 'card',
  key: 'card',
  item: {
    event: stepEvent(1, { kind: 'artifact.produced', artifactKind: 'diff', documentId: 1, summary: 'a diff' }),
    side: 'left',
    end: null,
    problem: null,
  },
};
const problem: CardRow = {
  ...card,
  key: 'problem',
  item: { ...card.item, problem: { cause: 'exit code 2', action: 'command: make' } },
};
const fold: FoldedRow = {
  row: 'fold',
  key: 'fold',
  line: 'Read 2 files',
  at: '',
  durationMs: 2,
  reads: 2,
  searches: 0,
  rows: [action('r1', 'read'), action('r2', 'read')],
};

const rows = [
  fold,
  note('n1'),
  action('run', 'run'),
  action('edit', 'edit'),
  card,
  problem,
  note('n2'),
  action('call', 'call'),
];

describe('output filters', () => {
  it('counts Commands, Edits and Notes, and All as their sum, with a fold counting what it holds', () => {
    expect(outputCounts(rows)).toEqual({ all: 7, commands: 4, edits: 1, notes: 2 });
  });

  it('shows the rows of one filter in their order, with other cards under All only and a problem under every filter', () => {
    expect(rowsShown(rows, 'all')).toEqual(rows);
    expect(rowsShown(rows, 'commands').map((row) => row.key)).toEqual(['fold', 'run', 'problem', 'call']);
    expect(rowsShown(rows, 'edits').map((row) => row.key)).toEqual(['edit', 'problem']);
    expect(rowsShown(rows, 'notes').map((row) => row.key)).toEqual(['n1', 'problem', 'n2']);
  });

  it('shows the card of an agent launch under every filter, so the link to its exchanges leads somewhere', () => {
    const launch: CardRow = { ...card, key: 'launch', item: { ...card.item, bubble: {} as never } };
    expect(rowsShown([launch, note('n')], 'notes').map((row) => row.key)).toEqual(['launch', 'n']);
  });

  it('counts the rows of the events: a command that started and finished is one row, a card none', () => {
    const events = [
      stepEvent(1, {
        kind: 'agent.launched',
        runtime: 'claude',
        model: 'opus',
        tools: 'write',
        chatId: null,
        resumed: false,
      }),
      stepEvent(2, { kind: 'agent.message', text: 'Looking around', chars: 14 }),
      ...commandEvents(3, 's', { executable: 'make' }),
      stepEvent(5, { kind: 'artifact.produced', artifactKind: 'diff', documentId: 1, summary: 'a diff' }),
    ];

    expect(events).toHaveLength(5);
    expect(outputCountOf(events)).toBe(2);
  });
});
