import { RunMoves } from './run-moves';

/** A move the test ends itself. */
function held<T>() {
  let end!: (value: T) => void;
  let fail!: (error: Error) => void;
  const work = new Promise<T>((resolve, reject) => {
    end = resolve;
    fail = reject;
  });
  return { work, end, fail };
}

/** Whether `promise` has resolved after the queued microtasks ran. */
async function resolved(promise: Promise<unknown>): Promise<boolean> {
  let done = false;
  void promise.then(() => (done = true));
  await new Promise((resolve) => setImmediate(resolve));
  return done;
}

describe('RunMoves', () => {
  it('settles at once for a run with no move', async () => {
    expect(await resolved(new RunMoves().whenNoMove('A-1'))).toBe(true);
  });

  it('waits for a tracked move and returns its result', async () => {
    const moves = new RunMoves();
    const move = held<string>();
    const tracked = moves.track('A-1', move.work);
    const settled = moves.whenNoMove('A-1');

    expect(await resolved(settled)).toBe(false);
    move.end('resume');

    expect(await tracked).toBe('resume');
    expect(await resolved(settled)).toBe(true);
  });

  it('waits for a move tracked while it waits', async () => {
    const moves = new RunMoves();
    const first = held<void>();
    const second = held<void>();
    void moves.track('A-1', first.work);
    const settled = moves.whenNoMove('A-1');
    void moves.track('A-1', second.work);

    first.end();
    expect(await resolved(settled)).toBe(false);
    second.end();

    expect(await resolved(settled)).toBe(true);
  });

  it('settles after a move that failed, and the caller still gets the failure', async () => {
    const moves = new RunMoves();
    const move = held<void>();
    const tracked = moves.track('A-1', move.work);
    const settled = moves.whenNoMove('A-1');

    move.fail(new Error('host is down'));

    await expect(tracked).rejects.toThrow('host is down');
    expect(await resolved(settled)).toBe(true);
  });

  it('does not wait for the move of another run', async () => {
    const moves = new RunMoves();
    void moves.track('A-2', held<void>().work);

    expect(await resolved(moves.whenNoMove('A-1'))).toBe(true);
  });

  it('begins a step only after the moves tracked before it ended, and marks the run as stepping from then', async () => {
    const moves = new RunMoves();
    const move = held<void>();
    void moves.track('A-1', move.work);

    const beginning = moves.beginStep('A-1');
    expect([await resolved(beginning), moves.stepping('A-1')]).toEqual([false, false]);
    move.end();
    const release = await beginning;

    expect([moves.stepping('A-1'), moves.stepping('A-2')]).toEqual([true, false]);
    release();
    expect(moves.stepping('A-1')).toBe(false);
  });

  it('reads a move tracked after the step began as one that meets a stepping run, until the step ends', async () => {
    const moves = new RunMoves();
    const release = await moves.beginStep('A-1');

    void moves.track('A-1', held<void>().work);

    expect(moves.stepping('A-1')).toBe(true);
    release();
    release();
    expect(moves.stepping('A-1')).toBe(false);
  });

  it('settles at once for a run with no move under a signal that has not aborted', async () => {
    expect(await resolved(new RunMoves().whenNoMove('A-1', new AbortController().signal))).toBe(true);
  });

  it('ends both the move wait and the step start when the run halts while a move is in flight, and never marks the run stepping', async () => {
    const moves = new RunMoves();
    const move = held<void>();
    void moves.track('A-1', move.work);
    const halt = new AbortController();
    const reason = new Error('halted');

    const waiting = moves.whenNoMove('A-1', halt.signal);
    const beginning = moves.beginStep('A-1', halt.signal);
    halt.abort(reason);

    await expect(waiting).rejects.toBe(reason);
    await expect(beginning).rejects.toBe(reason);
    expect(moves.stepping('A-1')).toBe(false);
    move.end();
  });
});
