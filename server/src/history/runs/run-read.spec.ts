import { adoptRow, changedColumns, readValue, RunReadSubscriber, wasRead } from './run-read';
import { AgentCallRepository } from '../agent-calls/agent-call.repository';
import { repositoryDatabase } from '../repository.spec-helpers';
import { storeRun } from '../../testing/store-run.spec-helpers';
import { RunRepository } from './run.repository';
import type { RunEntity } from '../entities';

function loaded(): RunEntity {
  const run = { id: 1, key: 'K-1', prompt: 'a', generation: 0, agents: { implement: 'x' } } as unknown as RunEntity;
  new RunReadSubscriber().afterLoad(run);
  return run;
}

describe('run-read', () => {
  it('gives only the column the copy changed', () => {
    const run = loaded();
    expect(changedColumns(run)).toEqual({});
    run.prompt = 'b';
    expect(changedColumns(run)).toEqual({ prompt: 'b' });
  });

  it('never gives a kept figure, changed or not', () => {
    const run = { ...loaded(), spentUsd: 1, tokens: 2 };
    new RunReadSubscriber().afterLoad(run);
    run.spentUsd = 5;
    run.tokens = 9;
    run.prompt = 'b';
    expect(changedColumns(run)).toEqual({ prompt: 'b' });
    expect(changedColumns({ id: 1, key: 'K-1', returns: 3, activeMs: 4 } as RunEntity)).toEqual({ key: 'K-1' });
  });

  it('gives all columns but the id for a copy that was never read', () => {
    const run = { id: 1, key: 'K-1', prompt: 'a' } as RunEntity;
    expect(wasRead(run)).toBe(false);
    expect(changedColumns(run)).toEqual({ key: 'K-1', prompt: 'a' });
  });

  it('compares an object column by its value', () => {
    const run = loaded();
    run.agents = { implement: 'x' } as unknown as RunEntity['agents'];
    expect(changedColumns(run)).toEqual({});
    (run.agents as unknown as Record<string, string>).implement = 'y';
    expect(Object.keys(changedColumns(run))).toEqual(['agents']);
  });

  it('makes the copy and what it read the stored row', () => {
    const run = loaded();
    run.prompt = 'b';
    adoptRow(run, { id: 1, key: 'K-1', prompt: 'c', generation: 2, agents: null } as RunEntity);
    expect(run).toEqual(expect.objectContaining({ prompt: 'c', generation: 2 }));
    expect(changedColumns(run)).toEqual({});
  });
});

describe('readValue', () => {
  it('gives the value the copy read, whatever the copy holds now', () => {
    const run = loaded();
    run.prompt = 'b';
    (run.agents as unknown as Record<string, string>).implement = 'y';
    expect(readValue(run, 'prompt')).toBe('a');
    expect(readValue(run, 'agents')).toEqual({ implement: 'x' });
  });
});

describe('a run copy read before a request', () => {
  it('keeps the figures the request wrote when the copy is written, and its conditional write does not fail', async () => {
    const db = await repositoryDatabase();
    try {
      const runs = db.app.get(RunRepository);
      const calls = db.app.get(AgentCallRepository);
      await runs.begin('run-copy', 'implement');
      const copy = (await runs.findRun('run-copy'))!;
      const id = await calls.open({
        kind: 'call',
        startedAt: '2026-11-26T10:00:00.000Z',
        resumed: false,
        runtime: 'claude',
        model: 'm',
        requestText: '',
        runKey: 'run-copy',
      });
      const price = { input: 5, output: 25 };
      await calls.addRequest(id, { model: 'm', input: 1, cacheRead: 2, cacheWrite: 3, output: 4, usd: 0.5, price });
      copy.prompt = 'changed';
      await storeRun(runs, copy);
      expect(await runs.findRun('run-copy')).toMatchObject({ prompt: 'changed', spentUsd: 0.5, tokens: 10 });
    } finally {
      await db.close();
    }
  });
});
