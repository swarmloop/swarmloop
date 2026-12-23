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

  it('take after close rejects with FolderTurns is closed', async () => {
    const turns = new ArtifactTurns();
    await turns.close();
    await expect(turns.take('/artifacts')).rejects.toThrow('FolderTurns is closed');
  });
});
