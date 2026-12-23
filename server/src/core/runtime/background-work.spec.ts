import { backgroundWork, type WorkOwner } from './background-work';
import { flushPromises, gate } from './background-work.spec-helpers';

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

  it('queue runs work one after another, a failed work does not stop the next, and the caller gets the failure', async () => {
    const writer = backgroundWork.owner('Writer');
    const firstDone = gate();
    const events: string[] = [];
    const first = writer.queue(async () => {
      events.push('first start');
      await firstDone.passed;
      events.push('first end');
      throw new Error('first failed');
    });
    const second = writer.queue(async () => {
      events.push('second');
      return 'second result';
    });
    await flushPromises();
    expect(events).toEqual(['first start']);
    firstDone.open();
    await expect(first).rejects.toThrow('first failed');
    await expect(second).resolves.toBe('second result');
    expect(events).toEqual(['first start', 'first end', 'second']);
    await writer.close();
  });

  it('close waits for work queued on the owner after the close began', async () => {
    const writer = backgroundWork.owner('LateQueued');
    const workDone = gate();
    const events: string[] = [];
    const closing = writer.close().then(() => events.push('closed'));
    void writer.queue(async () => {
      await workDone.passed;
      events.push('work');
    });
    await flushPromises();
    expect(events).toEqual([]);
    workDone.open();
    await closing;
    expect(events).toEqual(['work', 'closed']);
  });

  it('refuses work queued or run after close has returned, naming the owner, and runs none of it', async () => {
    const writer = backgroundWork.owner('Closed');
    await writer.close();
    const ran = jest.fn(async () => 'ran');
    await expect(writer.queue(ran)).rejects.toThrow('Closed is closed');
    await expect(writer.run(ran)).rejects.toThrow('Closed is closed');
    expect(ran).not.toHaveBeenCalled();
    expect(backgroundWork.left()).toEqual([]);
  });

  it('refuses work tracked after close has returned, naming the owner, and does not count it', async () => {
    const writer = backgroundWork.owner('TrackedAfterClose');
    await writer.close();
    const started = gate();
    const late = started.passed.then(() => 'late');
    await expect(writer.track(late)).rejects.toThrow('TrackedAfterClose is closed');
    expect(backgroundWork.left()).toEqual([]);
    started.open();
    await late;
  });

  it('closeProcessOwners waits for work queued on a process owner during the close and refuses work after it', async () => {
    const shared = backgroundWork.owner('SharedByProcess', { ownedByProcess: true });
    const workDone = gate();
    const events: string[] = [];
    const closing = backgroundWork.closeProcessOwners().then(() => events.push('closed'));
    void shared.queue(async () => {
      await workDone.passed;
      events.push('work');
    });
    await flushPromises();
    expect(events).toEqual([]);
    workDone.open();
    await closing;
    expect(events).toEqual(['work', 'closed']);
    await expect(shared.queue(async () => 'late')).rejects.toThrow('SharedByProcess is closed');
  });

  it('closing an app owner leaves the work of a process owner running', async () => {
    const shared = backgroundWork.owner('SharedKeepsRunning', { ownedByProcess: true });
    const app = backgroundWork.owner('AppOwner');
    await app.close();
    await expect(shared.queue(async () => 'still runs')).resolves.toBe('still runs');
    await expect(app.queue(async () => 'refused')).rejects.toThrow('AppOwner is closed');
  });

  it('a second close returns at once', async () => {
    const writer = backgroundWork.owner('ClosedTwice');
    await writer.close();
    await writer.close();
  });

  it.each([
    ['the downstream close first', true],
    ['the feeder close first', false],
  ])(
    'close waits first for the work of the owners that feed it, so their late work on it is waited for with %s',
    async (_order, downstreamFirst) => {
      const feeder = backgroundWork.owner('Feeder');
      const downstream = backgroundWork.owner('Downstream', { fedBy: ['Feeder'] });
      const feederGate = gate();
      const events: string[] = [];
      void feeder.track(
        feederGate.passed.then(() => {
          void downstream.queue(async () => void events.push('downstream work'));
        }),
      );
      const closes = downstreamFirst ? [downstream.close(), feeder.close()] : [feeder.close(), downstream.close()];
      const downstreamClosed = (downstreamFirst ? closes[0] : closes[1]).then(() => events.push('downstream closed'));
      await flushPromises();
      expect(events).toEqual([]);
      feederGate.open();
      await Promise.all([...closes, downstreamClosed]);
      expect(events).toEqual(['downstream work', 'downstream closed']);
      await expect(downstream.queue(async () => 'late')).rejects.toThrow('Downstream is closed');
    },
  );
});
