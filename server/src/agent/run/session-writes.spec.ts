import { backgroundWork } from '../../core/runtime/background-work';
import type { SessionState } from '../limits/limits';
import type { SessionSlot } from './input';
import { SessionWrites } from './session-writes';

/** A slot whose saves are `save`; the writes use no other member of it. */
function slotOf(save: (state: SessionState) => Promise<void>): SessionSlot {
  return {
    read: () => Promise.resolve(null),
    save,
    drop: () => Promise.resolve(),
    countLaunch: () => Promise.resolve(),
  };
}

function state(chatId: string): SessionState {
  return { chatId, resumed: false, completed: false, killReason: null };
}

describe('SessionWrites', () => {
  it('runs the queued writes in order, and counts each one in its owner from the moment it is queued', async () => {
    const saved: (string | null)[] = [];
    const slot = slotOf(async (saving) => {
      saved.push(saving.chatId);
    });
    const writes = new SessionWrites(slot, backgroundWork.owner('SessionWrites'));
    writes.queue(state('a'));
    writes.queue(state('b'));
    expect(backgroundWork.left()).toContain('SessionWrites');
    await writes.write(state('c'));
    expect(saved).toEqual(['a', 'b', 'c']);
  });

  it('goes on with the next write when a queued write fails', async () => {
    const saved: (string | null)[] = [];
    const slot = slotOf(async (saving) => {
      if (saving.chatId === 'a') {
        throw new Error('disk');
      }
      saved.push(saving.chatId);
    });
    const writes = new SessionWrites(slot, backgroundWork.owner('SessionWrites'));
    writes.queue(state('a'));
    await writes.write(state('b'));
    expect(saved).toEqual(['b']);
  });

  it('gives the caller the rejection of its write and leaves no work in its owner', async () => {
    const slot = slotOf(async () => {
      throw new Error('disk');
    });
    const writes = new SessionWrites(slot, backgroundWork.owner('SessionWrites'));
    const written = writes.write(state('final'));
    expect(backgroundWork.left()).toContain('SessionWrites');
    await expect(written).rejects.toThrow('disk');
    await backgroundWork.settled();
    expect(backgroundWork.left()).not.toContain('SessionWrites');
  });
});
