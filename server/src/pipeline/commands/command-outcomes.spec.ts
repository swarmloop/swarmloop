import { ConflictException } from '@nestjs/common';
import type { CommandRepository } from '../../history/commands/command.repository';
import type { CommandEntity } from '../../history/entities';
import { CommandOutcomes } from './command-outcomes';

function stored(fields: Partial<CommandEntity>): CommandEntity {
  return { id: 'c1', state: 'accepted', result: null, runId: null, scope: null, ...fields } as CommandEntity;
}

function outcomesOf(find: (id: string) => Promise<CommandEntity | null>): CommandOutcomes {
  return new CommandOutcomes({ find } as unknown as CommandRepository);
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
});
