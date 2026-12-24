import { backgroundWork } from '../../core/runtime/background-work';
import { shouldResume, type SessionState } from '../limits/limits';
import { memorySlot } from '../../testing/memory-agent-steps';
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

  it('saves 1000 lines of one chat and the end as two saves', async () => {
    let saves = 0;
    const writes = new SessionWrites(
      slotOf(async () => {
        saves += 1;
      }),
      backgroundWork.owner('SessionWrites'),
    );
    for (let line = 0; line < 1000; line += 1) {
      writes.chatNamed(state('a'));
    }
    await writes.write(state('a'));
    expect(saves).toBe(2);
  });

  it('saves the first line of a resumed chat, which the stored row still calls completed', async () => {
    const slot = memorySlot();
    await slot.save({ chatId: 'chat-9', resumed: false, completed: true, killReason: null });
    const writes = new SessionWrites(slot, backgroundWork.owner('SessionWrites'));
    writes.chatNamed({ chatId: 'chat-9', resumed: true, completed: false, killReason: null });
    await backgroundWork.settled();
    expect(await slot.read()).toMatchObject({ chatId: 'chat-9', completed: false, resumed: true });
  });

  it('leaves the chat to resume from when a launch is cut after its first line', async () => {
    const slot = memorySlot();
    const writes = new SessionWrites(slot, backgroundWork.owner('SessionWrites'));
    writes.chatNamed(state('chat-5'));
    await backgroundWork.settled();
    const read = await slot.read();
    expect(read).toMatchObject({ chatId: 'chat-5', completed: false });
    expect(shouldResume(read, true)).toBe(true);
  });

  it('saves again for a second, different chat', async () => {
    const saved: (string | null)[] = [];
    const writes = new SessionWrites(
      slotOf(async (saving) => {
        saved.push(saving.chatId);
      }),
      backgroundWork.owner('SessionWrites'),
    );
    writes.chatNamed(state('a'));
    writes.chatNamed(state('b'));
    writes.chatNamed(state('a'));
    await backgroundWork.settled();
    expect(saved).toEqual(['a', 'b']);
  });

  it('keeps writing on a stop after a stream line of the same chat', async () => {
    const saved: (string | null)[] = [];
    const writes = new SessionWrites(
      slotOf(async (saving) => {
        saved.push(saving.chatId);
      }),
      backgroundWork.owner('SessionWrites'),
    );
    writes.chatNamed(state('a'));
    writes.queue(state('a'));
    await backgroundWork.settled();
    expect(saved).toEqual(['a', 'a']);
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
