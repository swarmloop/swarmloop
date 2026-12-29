import { flushPromises } from '../../../core/runtime/background-work.spec-helpers';
import { ArtifactTurns } from './folder-turns';

describe('ArtifactTurns', () => {
  it('close waits for a turn taken before it to be given back', async () => {
    const turns = new ArtifactTurns();
    const give = await turns.take('/artifacts');
    let closed = false;
    const closing = turns.close().then(() => (closed = true));
    await flushPromises();
    expect(closed).toBe(false);
    give();
    await closing;
    expect(closed).toBe(true);
  });

  it('a waiter a halt ends rejects with the halt, and its turn goes on to the next caller when it arrives', async () => {
    const turns = new ArtifactTurns();
    const holder = await turns.take('/artifacts');
    const halt = new AbortController();
    const reason = new Error('halted');
    const waiting = turns.take('/artifacts', halt.signal);
    const next = turns.take('/artifacts');
    halt.abort(reason);
    await expect(waiting).rejects.toBe(reason);
    holder();
    const give = await next;
    give();
    await turns.close();
  });

  it('take after close rejects with FolderTurns is closed', async () => {
    const turns = new ArtifactTurns();
    await turns.close();
    await expect(turns.take('/artifacts')).rejects.toThrow('FolderTurns is closed');
  });
});
