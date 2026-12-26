import type { DocumentEntity, RunEntity } from '../../../history/entities';
import type { Subtask } from '../../../contract/steps/subtask';
import { questionFor } from '../../implement/split/questions';
import { renderQuestions } from '../../research/record';
import { openItems } from './open-items';

const AT = '2026-01-01T00:00:00.000Z';
const epic = { epicAt: '2026-01-01T00:00:00.000Z', currentStep: 'implement' } as RunEntity;

const task = (id: string, status: Subtask['status']): Subtask => ({
  id,
  title: id,
  description: id,
  depends: [],
  files: [],
  proof: id,
  status,
});

const stored = (tasks: Subtask[], lines: string[]): DocumentEntity[] =>
  [
    { kind: 'subtasks', body: JSON.stringify(tasks) },
    { kind: 'subtask_questions', body: renderQuestions(lines) },
  ] as DocumentEntity[];

describe('the open items of an epic at implement', () => {
  it("lists a question of a task that is not skipped and drops the skipped task's", () => {
    const lines = [questionFor('a', 'Which one?', AT), questionFor('b', 'And this?', AT), questionFor('c', 'Why?', AT)];

    const items = openItems(epic, stored([task('a', 'running'), task('b', 'skipped'), task('c', 'merged')], lines), []);

    expect(items.map((item) => item.id)).toEqual([lines[0], lines[2]]);
  });

  it.each(['checks', 'code-review', 'pipeline'])(
    "still lists the open question of a part, and drops a skipped task's, at the epic's %s step",
    (step) => {
      const lines = [questionFor('a', 'Which one?', AT), questionFor('b', 'And this?', AT)];

      const items = openItems(
        { ...epic, currentStep: step },
        stored([task('a', 'running'), task('b', 'skipped')], lines),
        [],
      );

      expect(items.map((item) => item.id)).toEqual([lines[0]]);
    },
  );

  it("gives a part's question without stored parts the part's asker and a top run's the step", () => {
    const body = [{ kind: 'questions', body: renderQuestions(['Which one?']) }] as DocumentEntity[];
    const part = { currentStep: 'plan', key: 'epic-a2', taskId: 'a2', parentRunId: 1 } as RunEntity;
    const top = { currentStep: 'plan', key: 'run-1' } as RunEntity;

    expect(openItems(part, body, []).map((item) => item.parts?.asker)).toEqual(['subtask:a2']);
    expect(openItems(top, body, []).map((item) => item.parts?.asker)).toEqual(['plan']);
  });

  it('offers a pending url as a paste item and leaves a ticket url out', () => {
    const requirements = { currentStep: 'requirements' } as RunEntity;
    const pending = (url: string): DocumentEntity[] =>
      [{ kind: 'pending', body: JSON.stringify({ url }) }] as DocumentEntity[];

    expect(openItems(requirements, pending('https://example.test/browse/PROJ-3'), [])).toEqual([]);
    expect(openItems(requirements, pending('https://figma.example/1'), [])).toEqual([
      { kind: 'paste', id: 'https://figma.example/1', label: 'https://figma.example/1', answer: '' },
    ]);
  });
});
