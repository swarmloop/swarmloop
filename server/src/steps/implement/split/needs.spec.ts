import type { RunEntity } from '../../../history/entities';
import type { Subtask } from '../../../contract/steps/subtask';
import type { Need } from '../../shared/subtasks/needs';
import type { SubtaskOps } from '../../shared/subtasks/subtask-ops';
import type { OpenedStep } from '../../step-run';
import { SplitNeeds } from './needs';

const AT = '2026-01-01T00:00:00.000Z';
const parent = { key: 'epic' } as RunEntity;
const opened = { run: parent, startedAt: AT } as OpenedStep;

const task = (id: string, status: Subtask['status'], depends: string[] = []): Subtask => ({
  id,
  title: id,
  description: '',
  depends,
  files: [],
  proof: '',
  status,
});

/** The part `a` waits with `needs`; what its parent does for them is recorded in order. */
function world(
  needs: Need[],
  options: { askUp?: { answer: string | null; earlier?: boolean }; waitsAfter?: Need[] } = {},
) {
  let asked = false;
  const record: string[] = [];
  const subtasks = {
    find: async (_run: RunEntity, id: string) => ({ key: `epic-${id}`, status: 'waiting' }),
    needsOf: async (child: RunEntity) => {
      if (child.key !== 'epic-a') return [];
      return asked && options.waitsAfter ? options.waitsAfter : needs;
    },
    needsWrittenAt: async () => AT,
    settledAt: async (_parent: unknown, ids: readonly string[]) =>
      new Map(ids.map((id) => [id, '2026-01-02T00:00:00.000Z'])),
    mergeSummary: async () => 'adds the writers',
    catchUp: async () => void record.push('catch up'),
    rerun: async (_child: RunEntity, lines: string[]) => {
      record.push(`rerun: ${lines.join('|')}`);
      return 'sent';
    },
    waitFor: async (_child: RunEntity, words: string) => void record.push(`wait: ${words}`),
    askUp: async () => {
      record.push('asked up');
      asked = true;
      return {
        asked: 'epic-planner',
        level: 1,
        answer: options.askUp?.answer ?? null,
        ...(options.askUp?.earlier ? {} : { lines: [] }),
      };
    },
    askAbout: async () => {
      record.push('asked about');
      return null;
    },
  };
  return { needs: new SplitNeeds(subtasks as unknown as SubtaskOps), record };
}

const need = (id: string): Need => ({ id, what: 'the writers' });

describe('SplitNeeds run', () => {
  it('shows the wait of a part that needs a sibling it depends on, and asks and starts nothing', async () => {
    const { needs, record } = world([need('b')]);
    const tasks = [task('a', 'running', ['b']), task('b', 'running')];

    const pass = await needs.run(opened, tasks, 'contract', []);

    expect(record).toEqual(['wait: waiting for b (the writers)']);
    expect(pass).toEqual({ tasks, contract: 'contract', asks: [] });
    expect(await needs.pending(parent, tasks)).toBe(false);
  });

  it('moves the part onto the epic and reruns it once with the merge, when every sibling it named merged', async () => {
    const { needs, record } = world([need('b')]);

    await needs.run(opened, [task('a', 'running', ['b']), task('b', 'merged')], 'contract', []);

    expect(record).toEqual(['catch up', 'rerun: b merged: adds the writers']);
  });

  it('adds the edge of a need outside depends and waits while the sibling is open', async () => {
    const { needs, record } = world([need('b')]);

    const pass = await needs.run(opened, [task('a', 'running'), task('b', 'running')], 'contract', []);

    expect(pass.tasks.find((item) => item.id === 'a')?.depends).toEqual(['b']);
    expect(pass.contract).toContain('a depends on b: the writers');
    expect(record).toEqual(['wait: waiting for b (the writers)']);
  });

  it('asks up for a need that names no task, and adds no ask when the chain put the question', async () => {
    const { needs, record } = world([need('zzz')]);

    const pass = await needs.run(opened, [task('a', 'running'), task('b', 'running')], 'contract', []);

    expect(record).toEqual(['asked up']);
    expect(pass.asks).toEqual([]);
  });

  it('puts the question once when the starter was asked before and no answer comes', async () => {
    const { needs, record } = world([need('zzz')], { askUp: { answer: null, earlier: true } });

    const pass = await needs.run(opened, [task('a', 'running'), task('b', 'running')], 'contract', []);

    expect(record).toEqual(['asked up']);
    expect(pass.asks).toHaveLength(1);
    expect(pass.asks[0].question).toContain('a needs zzz: the writers');
  });

  it('keeps the decision and starts nothing when the answer tells the part to wait for other tasks', async () => {
    const { needs, record } = world([need('zzz')], { askUp: { answer: 'That is b.' }, waitsAfter: [need('b')] });

    const pass = await needs.run(opened, [task('a', 'running'), task('b', 'running')], 'contract', []);

    expect(record).toEqual(['asked up']);
    expect(pass.contract).toContain('That is b.');
    expect(pass.asks).toEqual([]);
  });

  it('reruns a part with the answer when the answer leaves its needs as they were', async () => {
    const { needs, record } = world([need('zzz')], { askUp: { answer: 'Build it here.' } });

    await needs.run(opened, [task('a', 'running'), task('b', 'running')], 'contract', []);

    expect(record).toEqual(['asked up', 'rerun: Build it here.']);
  });

  it('reruns a part once with the refusal when it needs a sibling that depends on it', async () => {
    const { needs, record } = world([need('b')]);

    await needs.run(opened, [task('a', 'running'), task('b', 'running', ['a'])], 'contract', []);

    expect(record).toEqual(['asked about', expect.stringContaining('rerun: b cannot go first:')]);
  });
});
