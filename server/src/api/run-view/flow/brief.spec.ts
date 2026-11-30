import type { DocumentEntity, RunEntity } from '../../../history/entities';
import type { BacklogEventRecord } from '../../../history/backlog/writers';
import { REASON } from '../../../contract/states/run-state';
import { briefOf } from './brief';

const planned = {
  prompt: 'Build the page.',
  taskId: 'f95',
  taskRevision: 2,
  state: 'waiting',
  stateReason: JSON.stringify({ code: REASON.notStarted, message: 'the owner starts it', on: 'backlog' }),
} as unknown as RunEntity;

const started = { ...planned, state: 'working', stateReason: null } as RunEntity;

const instruction = (body: string, by: string, at: string): DocumentEntity =>
  ({ kind: 'instructions:plan', body, path: by, createdAt: at }) as DocumentEntity;

const change = (
  task: string,
  before: string | undefined,
  at: string,
  via = 'the planner',
  after = 'Build the page.',
): BacklogEventRecord =>
  ({
    facts: { action: 'change task', task, via, ...(before === undefined ? {} : { before, after }) },
    createdAt: at,
  }) as unknown as BacklogEventRecord;

describe('briefOf', () => {
  it('is the description of a planned task, with its task and the planner last change', () => {
    const events = [
      change('f95', 'Newer before.', 't2', 'the planner', 'Planner text.'),
      change('f95', 'Older before.', 't1'),
    ];
    expect(briefOf({ run: planned, documents: [], backlog: 'shop', events })).toEqual({
      text: 'Build the page.',
      planned: true,
      instructions: [],
      task: { backlog: 'shop', slug: 'f95', revision: 2 },
      plannerChange: { before: 'Newer before.', after: 'Planner text.', at: 't2' },
    });
  });

  it("has no planner change once a person changed the description after it: the diff and Undo would cover the person's text", () => {
    const events = [change('f95', 'By the planner.', 't3', 'a person'), change('f95', 'Before.', 't1')];
    expect(briefOf({ run: planned, documents: [], backlog: 'shop', events }).plannerChange).toBeNull();
  });

  it("keeps the planner's change over a person's older change of the description", () => {
    const events = [change('f95', 'By the planner.', 't3'), change('f95', 'Before.', 't1', 'a person')];
    expect(briefOf({ run: planned, documents: [], backlog: 'shop', events }).plannerChange?.before).toBe(
      'By the planner.',
    );
  });

  it('ignores the change of another task and a change that kept the description', () => {
    const events = [change('f96', 'x', 't3'), change('f95', undefined, 't2')];
    expect(briefOf({ run: planned, documents: [], backlog: 'shop', events }).plannerChange).toBeNull();
  });

  it('is the prompt a started run began with, and lists the later instructions with time and author', () => {
    const run = { ...started, prompt: 'Build the page.\n\nUse tabs.\n\nNo emoji.' } as RunEntity;
    const documents = [
      instruction('Use tabs.', 'person', 't1'),
      { kind: 'requirements', body: 'x', path: '' } as DocumentEntity,
      instruction('No emoji.', 'planner', 't2'),
    ];
    const brief = briefOf({ run, documents, backlog: 'shop', events: [change('f95', 'b', 't9')] });
    expect(brief.text).toBe('Build the page.');
    expect(brief.planned).toBe(false);
    expect(brief.instructions).toEqual([
      { text: 'Use tabs.', at: 't1', by: 'person' },
      { text: 'No emoji.', at: 't2', by: 'planner' },
    ]);
    expect(brief.plannerChange).toBeNull();
  });

  it('has no task for a run that is no backlog task', () => {
    const run = { ...started, taskId: null } as RunEntity;
    expect(briefOf({ run, documents: [], backlog: undefined, events: [] }).task).toBeNull();
  });
});
