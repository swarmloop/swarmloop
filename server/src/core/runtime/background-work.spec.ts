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

  it('abandon() drops a tracked promise that never settles, and names its owner', () => {
    const crashed = backgroundWork.owner('Crashed');
    void crashed.track(gate().passed);
    expect(backgroundWork.abandon()).toEqual(['Crashed']);
    expect(backgroundWork.left()).toEqual([]);
  });

  it('abandon(owners) drops only the named owners, and leaves the work of another owner counted', async () => {
    const crashed = backgroundWork.owner('Crashed');
    const kept = backgroundWork.owner('Kept');
    void crashed.track(gate().passed);
    const keptDone = gate();
    void kept.track(keptDone.passed);
    expect(backgroundWork.abandon(['Crashed'])).toEqual(['Crashed']);
    expect(backgroundWork.left()).toEqual(['Kept']);
    const waiting = kept.settled();
    keptDone.open();
    await waiting;
    expect(backgroundWork.left()).toEqual([]);
  });

  it('abandon() ends a settled() of the register and of an owner that were already waiting', async () => {
    const crashed = backgroundWork.owner('Crashed');
    void crashed.track(gate().passed);
    const waits = [backgroundWork.settled(), crashed.settled()];
    backgroundWork.abandon();
    await Promise.all(waits);
  });

  it('abandon() on an empty register returns no owner', () => {
    expect(backgroundWork.abandon()).toEqual([]);
  });

  it('abandon() returns each owner that held work once, in the order left() gives them', () => {
    const first = backgroundWork.owner('First');
    const second = backgroundWork.owner('Second');
    void first.track(gate().passed);
    void second.track(gate().passed);
    void first.track(gate().passed);
    expect(backgroundWork.left()).toEqual(['First', 'Second']);
    expect(backgroundWork.abandon()).toEqual(['First', 'Second']);
  });

  it('counts work tracked after abandon() again, and a dropped promise that settles later changes nothing', async () => {
    const crashed = backgroundWork.owner('Crashed');
    const dropped = gate();
    void crashed.track(dropped.passed);
    backgroundWork.abandon();
    const late = backgroundWork.owner('Late');
    const lateDone = gate();
    void late.track(lateDone.passed);
    expect(backgroundWork.left()).toEqual(['Late']);
    const waiting = late.settled().then(() => 'settled');
    dropped.open();
    await flushPromises();
    expect(backgroundWork.left()).toEqual(['Late']);
    const events: string[] = [];
    void waiting.then((event) => events.push(event));
    await flushPromises();
    expect(events).toEqual([]);
    lateDone.open();
    await waiting;
    expect(backgroundWork.left()).toEqual([]);
  });
});
