import { runInHaltScope } from '../../../core/runtime/halt-scope';
import { settleAfterHalt } from '../../../testing/halt-clock.spec-helpers';
import { RunningWork } from '../../../sandbox/containers/running-work';
import { WorkRoom } from '../../../sandbox/limits/work-room';
import type { EnvironmentInput } from '../../project/types';
import { CheckPlaces } from './check-places';
import { CheckSlots, waitingText } from './check-slots';

/** The order of a command whose run is as old as every other run of a test that sets no age. */
const same = { age: '2026-01-01T00:00:00.000Z' };

/** Records the number of commands ahead that the words of a wait tell. */
const ahead = (into: number[]) => (text: string) => void into.push(Number(/\((\d+) ahead\)/.exec(text)?.[1]));

describe('CheckSlots', () => {
  it('numbers the places from 0 and keeps a command waiting when all are held', async () => {
    const slots = new CheckSlots(
      () => 3,
      () => undefined,
    );
    const first = await slots.take('r', 1, () => undefined, same);
    const second = await slots.take('r', 1, () => undefined, same);
    const third = await slots.take('r', 1, () => undefined, same);
    expect([first?.place, second?.place, third?.place]).toEqual([0, 1, 2]);
    const counts: number[] = [];
    let fourth: number | undefined;
    void slots.take('r', 1, ahead(counts), same).then((taken) => {
      fourth = taken?.place;
    });
    await Promise.resolve();
    expect(counts).toEqual([0]);
    expect(fourth).toBeUndefined();
  });

  it('gives a released number again to the command that waits', async () => {
    const slots = new CheckSlots(
      () => 3,
      () => undefined,
    );
    const taken = await Promise.all([0, 1, 2].map(() => slots.take('r', 1, () => undefined, same)));
    const waiting = slots.take('r', 1, () => undefined, same);
    taken[1]?.release();
    taken[1]?.release();
    expect((await waiting)?.place).toBe(1);
  });

  it('with 8 cores and CHECKS_PARALLEL 3 a third check of four cores waits and gets the place a finished one gave back', async () => {
    const slots = new CheckSlots(
      () => 3,
      () => 8,
    );
    const first = await slots.take('r', 4, () => undefined, same);
    const second = await slots.take('r', 4, () => undefined, same);
    const counts: number[] = [];
    const third = slots.take('r', 4, ahead(counts), same);
    second?.release();
    expect([first?.place, second?.place, (await third)?.place]).toEqual([0, 1, 1]);
    expect(counts).toEqual([0]);
  });

  it('never holds more places than the limit', async () => {
    const slots = new CheckSlots(
      () => 2,
      () => undefined,
    );
    const places: number[] = [];
    const run = async (): Promise<void> => {
      const taken = await slots.take('r', 1, () => undefined, same);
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
    expect(await slots.take('stopped', 1, () => undefined, same)).toBeNull();
    const held = await slots.take('r', 1, () => undefined, same);
    const waiting = slots.take('r', 1, () => undefined, same);
    slots.drop('r');
    expect(await waiting).toBeNull();
    held?.release();
  });

  describe('the cores of a place', () => {
    const none = (): void => undefined;
    /** Takes a place of `count` cores and records when it is given; `given()` is true from then on. */
    const takeOf = (slots: CheckSlots, count: number) => {
      const state: { given: boolean; cores?: number[] | null } = { given: false };
      const taken = slots.take('r', count, none, same).then((place) => {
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
      const places = await Promise.all(Array.from({ length: 8 }, () => slots.take('r', 1, none, same)));
      expect(places.map((place) => place?.cores)).toEqual([[0], [1], [2], [3], [4], [5], [6], [7]]);
      const ninth = takeOf(slots, 1);
      await Promise.resolve();
      expect(ninth.state.given).toBe(false);
      places[3]?.release();
      expect((await ninth.taken)?.cores).toEqual([3]);
    });

    it('lets a later command of the run start on a core the wide one does not need, and still gives the wide one four cores', async () => {
      const slots = new CheckSlots(
        () => 8,
        () => 8,
      );
      const small = await Promise.all(Array.from({ length: 6 }, () => slots.take('r', 1, none, same)));
      const wide = takeOf(slots, 4);
      const later = takeOf(slots, 1);
      expect((await later.taken)?.cores).toEqual([6]);
      expect(wide.state.given).toBe(false);
      small.slice(0, 3).forEach((place) => place?.release());
      expect((await wide.taken)?.cores).toEqual([0, 1, 2, 7]);
    });

    it('gives a command that names more cores than Docker has all of them, once none is held', async () => {
      const slots = new CheckSlots(
        () => 3,
        () => 8,
      );
      const one = await slots.take('r', 1, none, same);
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
      const held = await Promise.all(Array.from({ length: 3 }, () => slots.take('r', 1, none, same)));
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
      const places = await Promise.all([slots.take('r', 4, none, same), slots.take('r', 4, none, same)]);
      expect(places.map((place) => place?.cores)).toEqual([null, null]);
      const third = takeOf(slots, 4);
      await Promise.resolve();
      expect(third.state.given).toBe(false);
    });
  });

  describe('the order of the line', () => {
    const noop = (): void => undefined;
    const [older, younger] = [{ age: '2026-01-01T00:00:00.000Z' }, { age: '2026-01-02T00:00:00.000Z' }];
    /** Takes a place for a command and records its name when it gets one; the place is given back at once. */
    const takeIn = (
      slots: CheckSlots,
      order: string[],
      name: string,
      key: string,
      age: { age: string; fixesMain?: boolean; ready?: Promise<unknown> },
      onWait: (text: string) => void = noop,
    ) =>
      slots.take(key, 1, onWait, age).then((taken) => {
        order.push(name);
        taken?.release();
      });

    it('serves a command of an older run that arrives later before the waiting commands of a younger run', async () => {
      const slots = new CheckSlots(
        () => 1,
        () => undefined,
      );
      const held = await slots.take('z', 1, noop, older);
      const order: string[] = [];
      const [aheadB1, aheadB2, aheadA]: number[][] = [[], [], []];
      const waiting = [
        takeIn(slots, order, 'b1', 'b', younger, ahead(aheadB1)),
        takeIn(slots, order, 'b2', 'b', younger, ahead(aheadB2)),
        takeIn(slots, order, 'a1', 'a', older, ahead(aheadA)),
      ];
      expect([aheadA, aheadB1, aheadB2]).toEqual([[0], [0, 1], [1, 2]]);
      held?.release();
      await Promise.all(waiting);
      expect(order).toEqual(['a1', 'b1', 'b2']);
    });

    it('serves a command of a run that fixes main before the waiting commands of an older run', async () => {
      const slots = new CheckSlots(
        () => 1,
        () => undefined,
      );
      const held = await slots.take('z', 1, noop, older);
      const order: string[] = [];
      const waiting = [
        takeIn(slots, order, 'old1', 'a', older),
        takeIn(slots, order, 'old2', 'a', older),
        takeIn(slots, order, 'fix', 'f', { ...younger, fixesMain: true }),
      ];
      held?.release();
      await Promise.all(waiting);
      expect(order).toEqual(['fix', 'old1', 'old2']);
    });

    it('serves runs of one age by key and the commands of one run by arrival', async () => {
      const slots = new CheckSlots(
        () => 1,
        () => undefined,
      );
      const held = await slots.take('z', 1, noop, older);
      const order: string[] = [];
      const waiting = [
        takeIn(slots, order, 'c1', 'c', older),
        takeIn(slots, order, 'b1', 'b', older),
        takeIn(slots, order, 'c2', 'c', older),
        takeIn(slots, order, 'b2', 'b', older),
      ];
      held?.release();
      await Promise.all(waiting);
      expect(order).toEqual(['b1', 'b2', 'c1', 'c2']);
    });

    describe('a command that waits for a ready promise', () => {
      const gate = () => {
        let open: () => void = noop;
        const ready = new Promise<void>((resolve) => {
          open = resolve;
        });
        return { ready, open };
      };

      it('keeps its place and shows in the ahead number of later commands, and starts once it is ready', async () => {
        const slots = new CheckSlots(
          () => 1,
          () => undefined,
        );
        const held = await slots.take('z', 1, noop, older);
        const { ready, open } = gate();
        const order: string[] = [];
        const [aheadGated, aheadLater]: number[][] = [[], []];
        const gated = takeIn(slots, order, 'gated', 'a', { ...older, ready }, ahead(aheadGated));
        const later = takeIn(slots, order, 'later', 'b', younger, ahead(aheadLater));
        held?.release();
        await Promise.resolve();
        expect([order, aheadGated, aheadLater]).toEqual([[], [0], [1]]);
        open();
        await Promise.all([gated, later]);
        expect([order, aheadLater]).toEqual([
          ['gated', 'later'],
          [1, 0],
        ]);
      });

      it('is resolved with null when its run is dropped', async () => {
        const slots = new CheckSlots(
          () => 1,
          () => undefined,
        );
        const { ready } = gate();
        const waiting = slots.take('a', 1, noop, { ...older, ready });
        slots.drop('a');
        expect(await waiting).toBeNull();
      });
    });
  });

  describe('what an older command keeps', () => {
    const none = (): void => undefined;
    const [older, younger] = [{ age: '2026-01-01T00:00:00.000Z' }, { age: '2026-01-02T00:00:00.000Z' }];
    const gate = () => {
      let open: () => void = none;
      const ready = new Promise<void>((resolve) => {
        open = resolve;
      });
      return { ready, open };
    };
    /** Takes a place and records whether it was given; `given()` is true from then on. */
    const watch = (slots: CheckSlots, key: string, count: number, order: { age: string; ready?: Promise<unknown> }) => {
      const state: { given: boolean; cores?: number[] | null } = { given: false };
      const taken = slots.take(key, count, none, order).then((place) => {
        state.given = true;
        state.cores = place?.cores;
        return place;
      });
      return { state, taken };
    };

    it('on 8 CPUs keeps the cores a gated 6-core command lacks, so a younger 4-core command waits for it', async () => {
      const slots = new CheckSlots(
        () => 3,
        () => 8,
      );
      const held = await slots.take('a', 4, none, older);
      const { ready, open } = gate();
      const wide = watch(slots, 'a', 6, { ...older, ready });
      const other = watch(slots, 'b', 4, younger);
      await Promise.resolve();
      expect([wide.state.given, other.state.given]).toEqual([false, false]);
      held?.release();
      await Promise.resolve();
      expect([wide.state.given, other.state.given]).toEqual([false, false]);
      open();
      expect((await wide.taken)?.cores).toEqual([0, 1, 2, 3, 4, 5]);
      await Promise.resolve();
      expect(other.state.given).toBe(false);
      (await wide.taken)?.release();
      expect((await other.taken)?.cores).toEqual([0, 1, 2, 3]);
    });

    it('on 16 CPUs starts the younger 4-core command at once, on cores the older one does not hold', async () => {
      const slots = new CheckSlots(
        () => 3,
        () => 16,
      );
      await slots.take('a', 4, none, older);
      const { ready } = gate();
      const wide = watch(slots, 'a', 6, { ...older, ready });
      const other = watch(slots, 'b', 4, younger);
      expect((await other.taken)?.cores).toEqual([4, 5, 6, 7]);
      expect(wide.state.given).toBe(false);
    });

    it('with Docker’s cores unknown counts the place its run holds as its gated command’s own', async () => {
      const slots = new CheckSlots(
        () => 2,
        () => undefined,
      );
      await slots.take('a', 4, none, older);
      const { ready } = gate();
      const wide = watch(slots, 'a', 4, { ...older, ready });
      const other = watch(slots, 'b', 4, younger);
      expect((await other.taken)?.cores).toBeNull();
      expect(wide.state.given).toBe(false);
    });

    it('with Docker’s cores unknown keeps the only place for a gated command whose run gave its place back', async () => {
      const slots = new CheckSlots(
        () => 1,
        () => undefined,
      );
      const held = await slots.take('a', 4, none, older);
      const { ready, open } = gate();
      const wide = watch(slots, 'a', 4, { ...older, ready });
      const other = watch(slots, 'b', 4, younger);
      held?.release();
      await Promise.resolve();
      expect([wide.state.given, other.state.given]).toEqual([false, false]);
      open();
      await wide.taken;
      expect([wide.state.given, other.state.given]).toEqual([true, false]);
    });
  });

  describe('the memory of the room', () => {
    const GB = 1024 ** 3;
    const need = (gb: number) => ({ memoryBytes: gb * GB, cpus: 0 });
    /** A room of 8 GB over real running work, and a line of `limit` places on it. */
    function roomed(limit = 3) {
      const room = new WorkRoom(new RunningWork());
      room.useSize(() => ({ totalBytes: 8 * GB, cpus: 8 }));
      return {
        room,
        slots: new CheckSlots(
          () => limit,
          () => undefined,
          undefined,
          room,
        ),
      };
    }
    /** Takes a place for a command that needs `gb` GB and records what it is told and, once given, its place. */
    const takeNeeding = (slots: CheckSlots, key: string, gb: number, started: string[] = []) => {
      const told: string[] = [];
      const taken = slots
        .take(key, 1, (text) => told.push(text), { ...same, need: need(gb) })
        .then((place) => {
          if (place) started.push(key);
          return place;
        });
      return { told, taken };
    };

    it('tells a command that waits for memory the words of the room, and starts it when the memory is free', async () => {
      const { slots } = roomed();
      const big = await takeNeeding(slots, 'big', 6).taken;
      const waiting = takeNeeding(slots, 'next', 4);
      expect(waiting.told).toEqual(['waiting for memory: needs 4.0 GB, 2.0 GB free']);
      big?.release();
      expect(await waiting.taken).toMatchObject({ place: 0 });
    });

    it('keeps the memory an older command lacks, so a small later command does not pass it', async () => {
      const { slots } = roomed();
      const started: string[] = [];
      const running = await takeNeeding(slots, 'running', 6, started).taken;
      const old = takeNeeding(slots, 'old', 4, started);
      const small = takeNeeding(slots, 'small', 1, started);
      await Promise.resolve();
      expect(started).toEqual(['running']);
      expect(small.told).toEqual(['waiting for memory: needs 1.0 GB, 0.0 GB free']);
      running?.release();
      await Promise.all([old.taken, small.taken]);
      expect(started).toEqual(['running', 'old', 'small']);
    });

    it('starts a waiting command when the room frees without a place of this line coming back', async () => {
      const { room, slots } = roomed();
      room.enter('agent', need(6), 'agent');
      const waiting = takeNeeding(slots, 'next', 4);
      expect(waiting.told).toHaveLength(1);
      room.leave('agent');
      expect(await waiting.taken).toMatchObject({ place: 0 });
    });

    it('keeps no memory for a command that a command before it in the line holds back from the place', async () => {
      const { room, slots } = roomed(1);
      room.enter('agent', need(6), 'agent');
      const young = takeNeeding(slots, 'young', 3);
      expect(young.told).toEqual(['waiting for memory: needs 3.0 GB, 2.0 GB free']);
      // A run created before it comes to the line after it, with a need that the 3 GB kept for `young` would refuse.
      const older = slots.take('older', 1, () => undefined, { age: '2025-01-01T00:00:00.000Z', need: need(5.5) });
      room.leave('agent');
      const place = await older;
      expect(place).toMatchObject({ place: 0 });
      place?.release();
      expect(await young.taken).toMatchObject({ place: 0 });
    });

    it('forgets a dropped command in the room, so a later command starts', async () => {
      const { slots } = roomed();
      const started: string[] = [];
      await takeNeeding(slots, 'running', 6, started).taken;
      const dropped = takeNeeding(slots, 'dropped', 4, started);
      const later = takeNeeding(slots, 'later', 1, started);
      await Promise.resolve();
      expect(started).toEqual(['running']);
      slots.drop('dropped');
      expect(await dropped.taken).toBeNull();
      expect(await later.taken).toMatchObject({ place: 1 });
    });

    it("joins the start its step holds, so a command that does not fit beside it starts, and the step's start stays", async () => {
      const { room, slots } = roomed();
      // The step's agent and services hold 4 GB of the 8 GB; the command and its services need 5 GB, which never fits beside them.
      room.enter('step', need(4), 'agent');
      const joined = await slots.take('run', 1, () => undefined, { ...same, need: need(5), joins: 'step' });
      expect(joined).toMatchObject({ place: 0, start: 'step' });
      expect(room.has('step')).toBe(true);
      joined?.release();
      expect(room.has('step')).toBe(true);
    });

    it("leaves the step's start in the room when a command that joined it is dropped", async () => {
      const { room, slots } = roomed(1);
      room.enter('step', need(4), 'agent');
      const first = await takeNeeding(slots, 'first', 1).taken;
      const waiting = slots.take('run', 1, () => undefined, { ...same, joins: 'step' });
      slots.drop('run');
      expect(await waiting).toBeNull();
      expect(room.has('step')).toBe(true);
      first?.release();
    });

    it('holds a set CHECKS_PARALLEL as before, telling the number ahead while memory is free', async () => {
      const { slots } = roomed(1);
      const first = await takeNeeding(slots, 'first', 1).taken;
      const second = takeNeeding(slots, 'second', 1);
      await Promise.resolve();
      expect(second.told).toEqual([waitingText(0)]);
      first?.release();
      expect(await second.taken).toMatchObject({ place: 0 });
    });
  });
});

describe('CheckPlaces under a halt of the run', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('ends a check that waits for the core reading with the halt, and holds no place for the next check', async () => {
    let reads = 0;
    const places = new CheckPlaces({
      checksParallel: () => 1,
      readCores: () => (reads++ === 0 ? new Promise(() => undefined) : Promise.resolve({ cpus: 4 })),
    });
    const need = { command: 1, browser: 0 };
    const input = (key: string) =>
      ({ key, run: { createdAt: '2026-01-01T00:00:00.000Z' } }) as unknown as EnvironmentInput;
    const halt = new AbortController();
    const reason = new Error('halted');
    const waiting = runInHaltScope(halt.signal, () =>
      places.withPlace(
        input('r1'),
        need,
        () => undefined,
        () => Promise.resolve('ran'),
      ),
    );
    const { value } = await settleAfterHalt(halt, reason, waiting);
    expect(value).toBe(reason);
    expect(
      await places.withPlace(
        input('r2'),
        need,
        () => undefined,
        () => Promise.resolve('ran'),
      ),
    ).toBe('ran');
  });
});
