import { ConflictException } from '@nestjs/common';
import type { CommandRepository } from '../../history/commands/command.repository';
import type { CommandEntity } from '../../history/entities';
import { ERROR_CODES } from '../../contract/reasons/error-codes';
import { refusedAsBusy, runBusy } from '../../history/commands/run-busy';
import { CommandOutcomes } from './command-outcomes';

function stored(fields: Partial<CommandEntity>): CommandEntity {
  return { id: 'c1', state: 'accepted', result: null, runId: null, scope: null, ...fields } as CommandEntity;
}

const busyRefusal = JSON.stringify({ error: { message: 'proj-1 is already running', code: ERROR_CODES.RUN_BUSY } });

function outcomesOf(
  find: (id: string) => Promise<CommandEntity | null>,
  keyOf: (command: CommandEntity) => Promise<string | null> = () => Promise.resolve(null),
): CommandOutcomes {
  return new CommandOutcomes({ find, keyOf } as unknown as CommandRepository);
}

describe('CommandOutcomes', () => {
  it('answers with what an earlier executor stored for an ended command', async () => {
    const result = JSON.stringify({ value: { key: 'proj-1' } });
    const outcomes = outcomesOf(() => Promise.resolve(stored({ state: 'succeeded', result })));

    expect(await outcomes.outcome(stored({}))).toEqual({ ok: true, value: { key: 'proj-1' } });
  });

  it('answers a failed stored command with its message', async () => {
    const result = JSON.stringify({ error: { message: 'server restarted' } });
    const outcomes = outcomesOf(() => Promise.resolve(stored({ state: 'failed', result })));

    expect(await outcomes.outcome(stored({}))).toEqual({
      ok: false,
      error: new ConflictException('server restarted'),
    });
  });

  it('answers with what the executor settles for a command that is still running', async () => {
    const outcomes = outcomesOf(() => Promise.resolve(stored({ state: 'executing' })));

    const waiting = outcomes.outcome(stored({}));
    outcomes.settle('c1', { ok: true, value: 'done' });

    expect(await waiting).toEqual({ ok: true, value: 'done' });
  });

  it('ends its read of the stored command before it returns, even when the executor has already settled', async () => {
    let finishRead: (command: CommandEntity | null) => void = () => undefined;
    const outcomes = outcomesOf(() => new Promise((resolve) => (finishRead = resolve)));
    let answered = false;

    const waiting = outcomes.outcome(stored({})).then((outcome) => {
      answered = true;
      return outcome;
    });
    outcomes.settle('c1', { ok: true, value: 'done' });
    await Promise.resolve();
    expect(answered).toBe(false);

    finishRead(stored({ state: 'executing' }));

    expect(await waiting).toEqual({ ok: true, value: 'done' });
  });

  it('fails with the failure of its read instead of leaving it unhandled', async () => {
    const outcomes = outcomesOf(() => Promise.reject(new Error('Connection terminated')));

    await expect(outcomes.outcome(stored({}))).rejects.toThrow('Connection terminated');
  });

  it('answers a superseded stored command with a conflict', async () => {
    const outcomes = outcomesOf(() => Promise.resolve(stored({ state: 'superseded', result: null })));

    expect(await outcomes.outcome(stored({}))).toEqual({
      ok: false,
      error: new ConflictException('the command is superseded'),
    });
    expect(outcomes.pending()).toBe(0);
  });

  it("answers a stored busy refusal with its run's key", async () => {
    const outcomes = outcomesOf(
      () => Promise.resolve(stored({ state: 'failed', result: busyRefusal })),
      () => Promise.resolve('proj-1'),
    );

    const outcome = await outcomes.outcome(stored({}));

    expect(outcome).toEqual({ ok: false, error: runBusy('proj-1') });
    expect(outcome.ok === false && refusedAsBusy(outcome.error)).toBe(true);
    expect(outcomes.pending()).toBe(0);
  });

  it('answers a stored busy refusal without a key with its message', async () => {
    const outcomes = outcomesOf(
      () => Promise.resolve(stored({ state: 'failed', result: busyRefusal })),
      () => Promise.resolve(null),
    );

    expect(await outcomes.outcome(stored({}))).toEqual({
      ok: false,
      error: new ConflictException('proj-1 is already running'),
    });
    expect(outcomes.pending()).toBe(0);
  });

  it('removes its waiter when its read of the stored command fails', async () => {
    const outcomes = outcomesOf(() => Promise.reject(new Error('Connection terminated')));

    await expect(outcomes.outcome(stored({}))).rejects.toThrow('Connection terminated');

    expect(outcomes.pending()).toBe(0);
  });

  it("removes its waiter when its read of a busy refusal's key fails", async () => {
    const outcomes = outcomesOf(
      () => Promise.resolve(stored({ state: 'failed', result: busyRefusal })),
      () => Promise.reject(new Error('Connection terminated')),
    );

    await expect(outcomes.outcome(stored({}))).rejects.toThrow('Connection terminated');

    expect(outcomes.pending()).toBe(0);
  });

  it('keeps the waiter of another caller on the same id when one read fails', async () => {
    const reads = [
      () => Promise.reject(new Error('Connection terminated')),
      () => Promise.resolve(stored({ state: 'executing' })),
    ];
    const outcomes = outcomesOf(() => (reads.shift() ?? (() => Promise.resolve(null)))());

    const failed = outcomes.outcome(stored({}));
    const waiting = outcomes.outcome(stored({}));

    await expect(failed).rejects.toThrow('Connection terminated');
    expect(outcomes.pending()).toBe(1);

    outcomes.settle('c1', { ok: true, value: 'done' });

    expect(await waiting).toEqual({ ok: true, value: 'done' });
    expect(outcomes.pending()).toBe(0);
  });
});
