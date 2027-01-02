import type { RunEntity } from '../../../history/entities';
import type { Subtask } from '../../../contract/steps/subtask';
import { renderQuestions } from '../../research/record';
import type { Delivery, SubtaskOps } from '../../shared/subtasks/subtask-ops';
import { questionFor, SplitQuestions } from './questions';

const AT = '2026-01-01T00:00:00.000Z';
const parent = { key: 'epic' } as RunEntity;
const tasks = [{ id: 'a', status: 'running' }] as Subtask[];
const question = questionFor('a', 'Which column?', AT);
const body = renderQuestions([question]);
const answers = `question: ${question}\nanswer: The id column.\n`;

/** One part `a`, as far as the epic's delivery reads it. */
function world(options: {
  asking: boolean;
  held: boolean[];
  delivered: Delivery;
  needs?: string[];
  /** The record of the part `epic-a`: the ids of its own asks each copy stands for. */
  record?: { line: string; questions: string[] }[];
  status?: string;
}) {
  const held = [...options.held];
  const sent: string[] = [];
  const subtasks = {
    find: async (_run: RunEntity, id: string) => ({ key: `epic-${id}`, status: options.status ?? 'waiting' }),
    held: async () => held[0] ?? false,
    sendHeld: async () => {
      sent.push('held start');
      return held.shift() ? 'held' : 'sent';
    },
    asking: async () => options.asking,
    needsOf: async () => (options.needs ?? []).map((id) => ({ id, what: 'w', why: '' })),
    rerun: async (_child: RunEntity, lines: string[]) => {
      sent.push(`rerun: ${lines.join('|')}`);
      return options.delivered;
    },
    deliverAnswer: async (_child: RunEntity, text: string, ids?: string[]) => {
      sent.push(`answer: ${text}${ids ? ` for ${ids.join('|')}` : ''}`);
      return options.delivered;
    },
  };
  const documents = {
    latestBody: async () =>
      options.record ? JSON.stringify(options.record.map((entry) => ({ ...entry, holder: 'person' }))) : null,
  };
  return { questions: new SplitQuestions(subtasks as unknown as SubtaskOps, documents as never), sent };
}

describe('SplitQuestions deliver', () => {
  it('closes the line and writes the decision when the part is held, without failing', async () => {
    const { questions, sent } = world({ asking: true, held: [], delivered: 'held' });

    const result = await questions.deliver(parent, '', body, answers, AT, tasks);

    expect(sent).toEqual(['answer: The id column.']);
    expect(result.body).toBe('');
    expect(result.contract).toContain('The id column.');
  });

  it('sends a held start again before it delivers an answer, at every pass', async () => {
    const { questions, sent } = world({ asking: true, held: [true], delivered: 'sent' });

    await questions.deliver(parent, '', body, answers, AT, tasks);

    expect(sent).toEqual(['held start', 'answer: The id column.']);
  });

  it('leaves the held start of a skipped task alone: the door would refuse it and fail the epic', async () => {
    const { questions, sent } = world({ asking: false, held: [true], delivered: 'sent' });

    await questions.deliver(parent, '', '', '', AT, [{ id: 'a', status: 'skipped' }] as Subtask[]);

    expect(sent).toEqual([]);
  });

  it('sends nothing for a part that holds no start and has no answer', async () => {
    const { questions, sent } = world({ asking: false, held: [], delivered: 'sent' });

    const result = await questions.deliver(parent, '', body, '', AT, tasks);

    expect(sent).toEqual([]);
    expect(result.body).toBe(body);
  });
});

describe('SplitQuestions handDown', () => {
  it('gives a part that asks the answer and writes the decision at the given time', async () => {
    const { questions, sent } = world({ asking: true, held: [], delivered: 'sent' });

    const contract = await questions.handDown(parent, 'a', 'The id column.', AT, '');

    expect(sent).toEqual(['answer: The id column.']);
    expect(contract).toContain('The id column.');
  });

  it('reruns a part that waits with needs with the answer as its line, and a held part keeps the decision', async () => {
    const { questions, sent } = world({ asking: false, held: [], delivered: 'held', needs: ['b'] });

    const contract = await questions.handDown(parent, 'a', 'Use b.', AT, '');

    expect(sent).toEqual(['rerun: Use b.']);
    expect(contract).toContain('Use b.');
  });
});

describe('SplitQuestions answer from above counts for the asks of its copy', () => {
  it('gives the answer to the asks the part recorded for the copy, and to no other', async () => {
    const { questions, sent } = world({
      asking: true,
      held: [],
      delivered: 'sent',
      record: [{ line: question, questions: ['which column?'] }],
    });

    const result = await questions.deliver(parent, '', body, answers, AT, tasks);

    expect(sent).toEqual(['answer: The id column. for which column?']);
    expect(result.contract).toContain('The id column.');
  });

  it('reruns a waiting part whose copy lists no ask, a picture or a need, and keeps the decision', async () => {
    const { questions, sent } = world({
      asking: false,
      held: [],
      delivered: 'sent',
      record: [{ line: question, questions: [] }],
    });

    const result = await questions.deliver(parent, '', body, answers, AT, tasks);

    expect(sent).toEqual(['rerun: The id column.']);
    expect(result.contract).toContain('The id column.');
  });

  it('starts a part that is done by nothing, and keeps the decision', async () => {
    const { questions, sent } = world({
      asking: false,
      held: [],
      delivered: 'sent',
      status: 'done',
      record: [{ line: question, questions: [] }],
    });

    const contract = await questions.handDown(parent, 'a', 'Use b.', AT, '', { line: question });

    expect(sent).toEqual([]);
    expect(contract).toContain('Use b.');
  });

  it('counts an answer the record did not hold when the ask was put for the questions that ask stood for', async () => {
    const { questions, sent } = world({ asking: true, held: [], delivered: 'sent' });

    await questions.handDown(parent, 'a', 'Use b.', AT, '', { ids: ['which column?'] });

    expect(sent).toEqual(['answer: Use b. for which column?']);
  });
});
