import { backgroundWork, type WorkOwner } from './background-work';

/** A promise that stays pending until `open` is called. */
function gate(): { open: () => void; passed: Promise<void> } {
  let open: () => void = () => undefined;
  const passed = new Promise<void>((resolve) => (open = resolve));
  return { open, passed };
}

/** Lets the promise callbacks queued so far run: a wait that ended early would have ended within these turns. */
async function flushPromises(): Promise<void> {
  for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
}

describe('backgroundWork', () => {
  it('waits for the work a pass queues for its owner after its own first await', async () => {
    const keeper: WorkOwner = backgroundWork.owner('Keeper');
    const first = gate();
    const second = gate();
    const events: string[] = [];
    const pass = keeper.track(
      (async () => {
        await first.passed;
        events.push('first pass');
        void keeper.track(
          (async () => {
            await second.passed;
            events.push('second pass');
          })(),
        );
      })(),
    );
    const settled = backgroundWork.settled().then(() => events.push('settled'));
    first.open();
    await pass;
    await flushPromises();
    expect(events).toEqual(['first pass']);
    second.open();
    await settled;
    expect(events).toEqual(['first pass', 'second pass', 'settled']);
  });

  it("waits for its owner's work and not for another owner's", async () => {
    const mine = backgroundWork.owner('Mine');
    const other = backgroundWork.owner('Other');
    const mineDone = gate();
    const otherDone = gate();
    const events: string[] = [];
    void mine.track(mineDone.passed.then(() => void events.push('mine')));
    void other.track(otherDone.passed.then(() => void events.push('other')));
    mineDone.open();
    await mine.settled();
    expect(events).toEqual(['mine']);
    expect(backgroundWork.left()).toEqual(['Other']);
    otherDone.open();
    await backgroundWork.settled();
    expect(events).toEqual(['mine', 'other']);
  });

  it('rejects a wait that gives up while work is left, naming the owner, and leaves that work counted', async () => {
    const stuck = backgroundWork.owner('Stuck');
    const never = gate();
    void stuck.track(never.passed);
    const giveUp = gate();
    const waiting = backgroundWork.settled(giveUp.passed);
    giveUp.open();
    await expect(waiting).rejects.toThrow('still running: Stuck');
    expect(backgroundWork.left()).toEqual(['Stuck']);
    never.open();
    await backgroundWork.settled();
  });

  it('forgets a tracked work that fails, and the caller still gets the failure', async () => {
    const failing = backgroundWork.owner('Failing');
    const failed = failing.track(Promise.reject(new Error('boom')));
    await expect(failed).rejects.toThrow('boom');
    expect(backgroundWork.left()).toEqual([]);
  });
});
