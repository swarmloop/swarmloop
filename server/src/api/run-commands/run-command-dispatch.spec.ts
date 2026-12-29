import 'reflect-metadata';
import type { CommandEntity } from '../../history/entities';
import type { CommandService } from '../../pipeline/commands/command.service';
import { acceptCommand, dispatchCommand } from './run-command-dispatch';

/** A command service whose command ends with `outcome`; its receipt reads the run at revision 4. */
function stubCommands(outcome: Promise<unknown>): CommandService {
  return {
    accept: jest.fn().mockResolvedValue({ command: { id: 'one' }, run: {}, replayed: false }),
    outcome: jest.fn().mockReturnValue(outcome),
    receiptOf: jest.fn().mockResolvedValue({ commandId: 'one', revision: 4, state: 'idle' }),
  } as unknown as CommandService;
}

describe('dispatchCommand', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('answers taken with its id and key when the command is still at work after 8 s', async () => {
    const answer = dispatchCommand(stubCommands(new Promise(() => undefined)), 'stop', 'proj-1', {}, undefined);
    await jest.advanceTimersByTimeAsync(8_000);
    expect(await answer).toEqual({ taken: true, key: 'proj-1', commandId: 'one', revision: 4, state: 'idle' });
  });

  it('leaves no failure unhandled when a command taken after 8 s fails later', async () => {
    let fail: (error: Error) => void = () => undefined;
    const outcome = new Promise((_resolve, reject) => {
      fail = reject;
    });
    const answer = dispatchCommand(stubCommands(outcome), 'stop', 'proj-1', {}, undefined);
    await jest.advanceTimersByTimeAsync(8_000);
    expect(await answer).toMatchObject({ taken: true });
    fail(new Error('the host refuses'));
    await jest.advanceTimersByTimeAsync(0);
  });

  it('answers the value and the receipt, and leaves no timer, when the command ends within 8 s', async () => {
    const answer = dispatchCommand(stubCommands(Promise.resolve({ status: 'done' })), 'stop', 'proj-1', {}, undefined);
    expect(await answer).toEqual({ status: 'done', commandId: 'one', revision: 4, state: 'idle' });
    expect(jest.getTimerCount()).toBe(0);
  });
});

describe('acceptCommand', () => {
  it('answers the command id while the handler has not finished', async () => {
    const asked: unknown[][] = [];
    const never = new Promise<never>(() => undefined);
    const commands = {
      acceptScoped: async (...call: unknown[]) => {
        asked.push(call);
        return { id: 'one' } as CommandEntity;
      },
      submit: () => never,
    } as unknown as CommandService;

    const accepted = await acceptCommand(
      commands,
      'create-repository',
      'repositories:alice',
      { a: 1 },
      ' try-1 ',
      'alice',
    );

    expect(accepted).toEqual({ commandId: 'one' });
    expect(asked).toEqual([
      ['create-repository', 'repositories:alice', { a: 1 }, { idempotencyKey: 'try-1', actor: 'alice' }],
    ]);
  });
});
