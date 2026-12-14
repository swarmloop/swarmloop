import { CheckSlots, LineTurn } from './check-slots';

describe('CheckSlots', () => {
  it('numbers the places from 0 and keeps a command waiting when all are held', async () => {
    const slots = new CheckSlots(
      () => 3,
      () => undefined,
    );
    const first = await slots.take('r', 1, () => undefined);
    const second = await slots.take('r', 1, () => undefined);
    const third = await slots.take('r', 1, () => undefined);
    expect([first?.place, second?.place, third?.place]).toEqual([0, 1, 2]);
    const ahead: number[] = [];
    let fourth: number | undefined;
    void slots
      .take('r', 1, (count) => ahead.push(count))
      .then((taken) => {
        fourth = taken?.place;
      });
    await Promise.resolve();
    expect(ahead).toEqual([0]);
    expect(fourth).toBeUndefined();
  });

  it('gives a released number again to the command that waits', async () => {
    const slots = new CheckSlots(
      () => 3,
      () => undefined,
    );
    const taken = await Promise.all([0, 1, 2].map(() => slots.take('r', 1, () => undefined)));
    const waiting = slots.take('r', 1, () => undefined);
    taken[1]?.release();
    taken[1]?.release();
    expect((await waiting)?.place).toBe(1);
  });

  it('with 8 cores and CHECKS_PARALLEL 3 a third check of four cores waits and gets the place a finished one gave back', async () => {
    const slots = new CheckSlots(
      () => 3,
      () => 8,
    );
    const first = await slots.take('r', 4, () => undefined);
    const second = await slots.take('r', 4, () => undefined);
    const ahead: number[] = [];
    const third = slots.take('r', 4, (count) => ahead.push(count));
    second?.release();
    expect([first?.place, second?.place, (await third)?.place]).toEqual([0, 1, 1]);
    expect(ahead).toEqual([0]);
  });

  it('never holds more places than the limit', async () => {
    const slots = new CheckSlots(
      () => 2,
      () => undefined,
    );
    const places: number[] = [];
    const run = async (): Promise<void> => {
      const taken = await slots.take('r', 1, () => undefined);
      places.push(taken?.place ?? -1);
      taken?.release();
    };
    await Promise.all([run(), run(), run(), run()]);
    expect(places.every((place) => place >= 0 && place < 2)).toBe(true);
  });

  it('gives null to a halted run and to a command that was dropped', async () => {
    const slots = new CheckSlots(
      () => 1,
      () => undefined,
      (key) => key === 'stopped',
    );
    expect(await slots.take('stopped', 1, () => undefined)).toBeNull();
    const held = await slots.take('r', 1, () => undefined);
    const waiting = slots.take('r', 1, () => undefined);
    slots.drop('r');
    expect(await waiting).toBeNull();
    held?.release();
  });

  describe('the cores of a place', () => {
    const none = (): void => undefined;
    /** Takes a place of `count` cores and records when it is given; `given()` is true from then on. */
    const takeOf = (slots: CheckSlots, count: number) => {
      const state: { given: boolean; cores?: number[] | null } = { given: false };
      const taken = slots.take('r', count, none).then((place) => {
        state.given = true;
        state.cores = place?.cores;
        return place;
      });
      return { state, taken };
    };

    it('runs eight commands that name one core at once on eight CPUs, each on its own core', async () => {
      const slots = new CheckSlots(
        () => 8,
        () => 8,
      );
      const places = await Promise.all(Array.from({ length: 8 }, () => slots.take('r', 1, none)));
      expect(places.map((place) => place?.cores)).toEqual([[0], [1], [2], [3], [4], [5], [6], [7]]);
      const ninth = takeOf(slots, 1);
      await Promise.resolve();
      expect(ninth.state.given).toBe(false);
      places[3]?.release();
      expect((await ninth.taken)?.cores).toEqual([3]);
    });

    it('keeps a command that names four cores waiting until four are free, and no later one passes it', async () => {
      const slots = new CheckSlots(
        () => 8,
        () => 8,
      );
      const small = await Promise.all(Array.from({ length: 6 }, () => slots.take('r', 1, none)));
      const wide = takeOf(slots, 4);
      const later = takeOf(slots, 1);
      await Promise.resolve();
      expect([wide.state.given, later.state.given]).toEqual([false, false]);
      small[0]?.release();
      await Promise.resolve();
      expect([wide.state.given, later.state.given]).toEqual([false, false]);
      small[1]?.release();
      expect((await wide.taken)?.cores).toEqual([0, 1, 6, 7]);
      await Promise.resolve();
      expect(later.state.given).toBe(false);
      small[2]?.release();
      expect((await later.taken)?.cores).toEqual([2]);
    });

    it('gives a command that names more cores than Docker has all of them, once none is held', async () => {
      const slots = new CheckSlots(
        () => 3,
        () => 8,
      );
      const one = await slots.take('r', 1, none);
      const all = takeOf(slots, 12);
      await Promise.resolve();
      expect(all.state.given).toBe(false);
      one?.release();
      expect((await all.taken)?.cores).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    });

    it('still caps the commands at once at the limit when cores are free', async () => {
      const slots = new CheckSlots(
        () => 3,
        () => 8,
      );
      const held = await Promise.all(Array.from({ length: 3 }, () => slots.take('r', 1, none)));
      const fourth = takeOf(slots, 1);
      await Promise.resolve();
      expect(fourth.state.given).toBe(false);
      held[0]?.release();
      expect((await fourth.taken)?.cores).toEqual([0]);
    });

    it('admits by count and gives no cores when Docker’s cores are unknown', async () => {
      const slots = new CheckSlots(
        () => 2,
        () => undefined,
      );
      const places = await Promise.all([slots.take('r', 4, none), slots.take('r', 4, none)]);
      expect(places.map((place) => place?.cores)).toEqual([null, null]);
      const third = takeOf(slots, 4);
      await Promise.resolve();
      expect(third.state.given).toBe(false);
    });
  });

  describe('the order of the line', () => {
    const noop = (_ahead?: number): void => undefined;
    /** Takes a place for a command and records its name when it gets one; the place is given back at once. */
    const takeIn = (
      slots: CheckSlots,
      order: string[],
      name: string,
      turn: LineTurn,
      onAhead: (ahead: number) => void = noop,
    ) =>
      slots.take(name, 1, onAhead, turn).then((taken) => {
        order.push(name);
        taken?.release();
      });

    it('a turn that holds a place puts its later command before a later turn’s waiting commands', async () => {
      const slots = new CheckSlots(
        () => 1,
        () => undefined,
      );
      const [turnA, turnB] = [new LineTurn(), new LineTurn()];
      const held = await slots.take('a0', 1, noop, turnA);
      const order: string[] = [];
      const [aheadB1, aheadB2, aheadA]: number[][] = [[], [], []];
      const waiting = [
        takeIn(slots, order, 'b1', turnB, (ahead) => aheadB1.push(ahead)),
        takeIn(slots, order, 'b2', turnB, (ahead) => aheadB2.push(ahead)),
        takeIn(slots, order, 'a1', turnA, (ahead) => aheadA.push(ahead)),
      ];
      expect([aheadA, aheadB1, aheadB2]).toEqual([[0], [0, 1], [1, 2]]);
      held?.release();
      await Promise.all(waiting);
      expect(order).toEqual(['a1', 'b1', 'b2']);
    });

    it('a turn that reached the line later never passes an earlier one', async () => {
      const slots = new CheckSlots(
        () => 1,
        () => undefined,
      );
      const [turnA, turnB, turnC] = [new LineTurn(), new LineTurn(), new LineTurn()];
      const held = await slots.take('a0', 1, noop, turnA);
      const order: string[] = [];
      const waiting = [
        takeIn(slots, order, 'b1', turnB),
        takeIn(slots, order, 'b2', turnB),
        takeIn(slots, order, 'c1', turnC),
        takeIn(slots, order, 'c2', turnC),
        takeIn(slots, order, 'b3', turnB),
      ];
      held?.release();
      await Promise.all(waiting);
      expect(order).toEqual(['b1', 'b2', 'b3', 'c1', 'c2']);
    });
  });
});
