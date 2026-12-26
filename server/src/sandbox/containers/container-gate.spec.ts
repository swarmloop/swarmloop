import { AppConfig } from '../../config/env/env';
import { testEnv } from '../../config/env/env.spec-helpers';
import { WorkRoom } from '../limits/work-room';
import type { WorkNeed } from '../limits/work-room';
import { ContainerDropped, ContainerGate } from './container-gate';
import type { AgentHold, SetupHold } from './container-gate';
import { RunningWork } from './running-work';

describe('ContainerGate', () => {
  it('starts not paused with nothing running', () => {
    const gate = new ContainerGate();
    expect(gate.paused()).toBe(false);
    expect(gate.running()).toBe(0);
  });

  it('lets a start through at once when not paused', async () => {
    const onPaused = jest.fn();
    await new ContainerGate().admit(onPaused, 'run');
    expect(onPaused).not.toHaveBeenCalled();
  });

  it('holds starts while paused, says so once each, and lets them through in order on resume', async () => {
    const gate = new ContainerGate();
    gate.pause();
    const order: string[] = [];
    const said: string[] = [];
    const first = gate.admit(() => said.push('first'), 'run').then(() => order.push('first'));
    const second = gate.admit(() => said.push('second'), 'run').then(() => order.push('second'));
    await Promise.resolve();
    expect(order).toEqual([]);
    expect(said).toEqual(['first', 'second']);
    gate.resume();
    await Promise.all([first, second]);
    expect(order).toEqual(['first', 'second']);
  });

  it('counts a container from its admission until its release, and a second release does not count twice', async () => {
    const gate = new ContainerGate();
    const first = await gate.admit(jest.fn(), 'run');
    const second = await gate.admit(jest.fn(), 'run');
    expect(gate.running()).toBe(2);
    first();
    first();
    expect(gate.running()).toBe(1);
    second();
    expect(gate.running()).toBe(0);
  });

  it('tells listeners only when the pause changes, until they unsubscribe', () => {
    const gate = new ContainerGate();
    const seen: boolean[] = [];
    const stop = gate.onChange((paused) => seen.push(paused));
    gate.resume();
    gate.pause();
    gate.pause();
    gate.resume();
    stop();
    gate.pause();
    expect(seen).toEqual([true, false]);
  });

  it('leaves a running container counted when it pauses', async () => {
    const gate = new ContainerGate();
    await gate.admit(jest.fn(), 'run');
    gate.pause();
    expect(gate.running()).toBe(1);
  });

  it('takes the containers of a stopped run out of the wait and starts nothing for them after resume', async () => {
    const gate = new ContainerGate();
    gate.pause();
    const stopped = gate.admit(jest.fn(), 'stopped');
    const other = gate.admit(jest.fn(), 'other');
    gate.drop('stopped');
    await expect(stopped).rejects.toBeInstanceOf(ContainerDropped);
    gate.resume();
    await other;
    expect(gate.running()).toBe(1);
  });

  describe('with a limit on agents', () => {
    const limited = (limit: number): ContainerGate =>
      new ContainerGate(new AppConfig(testEnv({ AGENTS_PARALLEL: limit })));
    const hold = (step: string, told: string[] = []): AgentHold => ({ step, onWait: (text) => told.push(text) });
    const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

    it('with a limit of 2, a third agent waits until one of two ends, then starts', async () => {
      const gate = limited(2);
      const first = await gate.admit(jest.fn(), 'run', hold('a'));
      await gate.admit(jest.fn(), 'run', hold('b'));
      let started = false;
      const third = gate.admit(jest.fn(), 'run', hold('c')).then(() => (started = true));
      await flush();
      expect(started).toBe(false);
      expect(gate.running()).toBe(2);
      first();
      await third;
      expect(gate.running()).toBe(2);
    });

    it('starts held agents in the order they came', async () => {
      const gate = limited(1);
      const first = await gate.admit(jest.fn(), 'run', hold('a'));
      const order: string[] = [];
      const releases: (() => void)[] = [];
      const queue = ['b', 'c', 'd'].map((step) =>
        gate.admit(jest.fn(), 'run', hold(step)).then((release) => {
          order.push(step);
          releases.push(release);
        }),
      );
      await flush();
      first();
      await flush();
      releases[0]?.();
      await flush();
      releases[1]?.();
      await Promise.all(queue);
      expect(order).toEqual(['b', 'c', 'd']);
    });

    it('does not count check containers in the agent limit', async () => {
      const gate = limited(2);
      await gate.admit(jest.fn(), 'run', hold('a'));
      await gate.admit(jest.fn(), 'run', hold('b'));
      await gate.admit(jest.fn(), 'run');
      await gate.admit(jest.fn(), 'run');
      expect(gate.running()).toBe(4);
      expect(gate.agentWait('run').running).toBe(2);
    });

    it('a Stop takes a held agent out of the line and the next one starts on a free place', async () => {
      const gate = limited(1);
      const first = await gate.admit(jest.fn(), 'busy', hold('a'));
      const stopped = gate.admit(jest.fn(), 'stopped', hold('b'));
      const next = gate.admit(jest.fn(), 'other', hold('c'));
      await flush();
      gate.drop('stopped');
      await expect(stopped).rejects.toBeInstanceOf(ContainerDropped);
      first();
      await next;
      expect(gate.running()).toBe(1);
    });

    it('lets agents under the limit start at once without saying anything', async () => {
      const told: string[] = [];
      const gate = limited(2);
      await gate.admit(jest.fn(), 'run', hold('a', told));
      await gate.admit(jest.fn(), 'run', hold('b', told));
      expect(told).toEqual([]);
    });

    it('tells a held agent once that it waits, with the busy places', async () => {
      const told: string[] = [];
      const gate = limited(1);
      const first = await gate.admit(jest.fn(), 'run', hold('a'));
      const second = gate.admit(jest.fn(), 'run', hold('b', told));
      await flush();
      first();
      await second;
      expect(told).toEqual(['Waiting for a free agent place (1 of 1 busy)']);
    });

    it('after a pause, agents beyond the limit wait in the line in arrival order', async () => {
      const gate = limited(1);
      gate.pause();
      const order: string[] = [];
      const releases: (() => void)[] = [];
      const all = ['a', 'b', 'c'].map((step) =>
        gate.admit(jest.fn(), 'run', hold(step)).then((release) => {
          order.push(step);
          releases.push(release);
        }),
      );
      gate.resume();
      await flush();
      expect(order).toEqual(['a']);
      releases[0]?.();
      await flush();
      releases[1]?.();
      await Promise.all(all);
      expect(order).toEqual(['a', 'b', 'c']);
    });

    it('hands out no place while paused, and starts the waiting agent on resume', async () => {
      const gate = limited(1);
      const first = await gate.admit(jest.fn(), 'run', hold('a'));
      const paused = jest.fn();
      let started = false;
      const second = gate.admit(paused, 'run', hold('b')).then(() => (started = true));
      await flush();
      gate.pause();
      expect(paused).toHaveBeenCalledTimes(1);
      first();
      await flush();
      expect(started).toBe(false);
      gate.resume();
      await second;
      expect(gate.running()).toBe(1);
    });

    it('agentWait names the waiting steps of a run and its running agents', async () => {
      const gate = limited(1);
      await gate.admit(jest.fn(), 'one', hold('plan'));
      void gate.admit(jest.fn(), 'two', hold('implement')).catch(() => undefined);
      void gate.admit(jest.fn(), 'two', hold('code-review-a')).catch(() => undefined);
      await flush();
      expect(gate.agentWait('two')).toEqual({
        steps: ['implement', 'code-review-a'],
        running: 0,
        text: 'Waiting for a free agent place (1 of 1 busy)',
      });
      expect(gate.agentWait('one').running).toBe(1);
      gate.drop('two');
    });

    describe('a start without a place', () => {
      const unplaced = (step: string, told: string[] = []): AgentHold => ({ ...hold(step, told), withoutPlace: true });

      it('is admitted at once while every place is taken and a start waits in the line, and says nothing', async () => {
        const told: string[] = [];
        const gate = limited(1);
        await gate.admit(jest.fn(), 'busy', hold('implement'));
        void gate.admit(jest.fn(), 'waiting', hold('plan')).catch(() => undefined);
        await flush();
        await gate.admit(jest.fn(), 'planner', unplaced('backlog-plan', told));
        expect(told).toEqual([]);
        expect(gate.running()).toBe(2);
        gate.drop('waiting');
      });

      it('is not counted in the places, and its release gives back none', async () => {
        const gate = limited(1);
        await gate.admit(jest.fn(), 'busy', hold('implement'));
        void gate.admit(jest.fn(), 'waiting', hold('plan')).catch(() => undefined);
        await flush();
        const release = await gate.admit(jest.fn(), 'planner', unplaced('backlog-plan'));
        expect(gate.agentWait('planner')).toMatchObject({
          steps: [],
          running: 0,
          text: expect.stringContaining('1 of 1'),
        });
        release();
        await flush();
        expect(gate.agentWait('waiting').steps).toEqual(['plan']);
        expect(gate.running()).toBe(1);
        gate.drop('waiting');
      });

      it('is held by the server pause, which its run shows, and goes on after resume', async () => {
        const gate = limited(1);
        await gate.admit(jest.fn(), 'busy', hold('implement'));
        gate.pause();
        const paused = jest.fn();
        let started = false;
        const planner = gate.admit(paused, 'planner', unplaced('backlog-plan')).then(() => (started = true));
        await flush();
        expect(paused).toHaveBeenCalledTimes(1);
        expect(started).toBe(false);
        expect(gate.startWait('planner')).toMatchObject({ code: 'SERVER_PAUSE' });
        gate.resume();
        await planner;
        expect(gate.startWait('planner')).toBeNull();
      });
    });

    describe('startWait', () => {
      const place = 'Waiting for a free agent place (1 of 1 busy)';

      it('gives the words only when an agent of the run waits and none of its agents runs', async () => {
        const gate = limited(1);
        const release = await gate.admit(jest.fn(), 'one', hold('plan'));
        expect(gate.startWait('one')).toBeNull();
        void gate.admit(jest.fn(), 'two', hold('implement')).catch(() => undefined);
        await flush();
        expect(gate.startWait('two')).toEqual({ code: 'AGENT_PLACE', message: place });
        expect(gate.startWait('one')).toBeNull();
        release();
        await flush();
        expect(gate.startWait('two')).toBeNull();
        expect(gate.startWait('none')).toBeNull();
      });

      it('gives the pause while an agent start of the run is held by it or waits in the line, and not for a check', async () => {
        const gate = limited(1);
        await gate.admit(jest.fn(), 'one', hold('plan'));
        void gate.admit(jest.fn(), 'two', hold('implement')).catch(() => undefined);
        await flush();
        gate.pause();
        void gate.admit(jest.fn(), 'three', hold('plan')).catch(() => undefined);
        void gate.admit(jest.fn(), 'check').catch(() => undefined);
        await flush();
        expect(gate.startWait('two')).toMatchObject({ code: 'SERVER_PAUSE' });
        expect(gate.startWait('three')).toMatchObject({ code: 'SERVER_PAUSE' });
        expect(gate.startWait('check')).toBeNull();
        expect(gate.startWait('one')).toBeNull();
        gate.resume();
        expect(gate.startWait('two')).toEqual({ code: 'AGENT_PLACE', message: place });
        gate.drop('two');
        gate.drop('three');
        gate.drop('check');
      });
    });
  });

  describe('with the memory and CPU room', () => {
    const GB = 1024 ** 3;
    const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
    const need = (gb: number, cpus = 1): WorkNeed => ({ memoryBytes: gb * GB, cpus });

    /** 16 GB less a reserve of 2 and 8 CPUs; a gate without AGENTS_PARALLEL unless a limit is given. */
    function roomed(limit?: number): { gate: ContainerGate; room: WorkRoom; work: RunningWork } {
      const work = new RunningWork();
      const room = new WorkRoom(work);
      room.useSize(() => ({ totalBytes: 14 * GB, cpus: 8 }));
      const config = limit === undefined ? undefined : new AppConfig(testEnv({ AGENTS_PARALLEL: limit }));
      return { gate: new ContainerGate(config, room), room, work };
    }

    const agent = (step: string, gb: number, told: string[] = [], start?: string): AgentHold => ({
      step,
      onWait: (text) => told.push(text),
      need: need(gb),
      ...(start ? { start } : {}),
    });
    const setup = (gb: number): SetupHold => ({ work: 'setup', need: need(gb, 0) });

    it('starts 8 of 20 waiting reviewers at once by the CPU, and the next when one ends', async () => {
      const { gate } = roomed();
      const releases: (() => void)[] = [];
      const reviewers = Array.from({ length: 20 }, (_, index) =>
        gate
          .admit(jest.fn(), `run-${index}`, agent('code-review-a', 0.3))
          .then((release) => void releases.push(release))
          .catch(() => undefined),
      );
      await flush();
      expect(releases).toHaveLength(8);
      releases[0]?.();
      await flush();
      expect(releases).toHaveLength(9);
      for (let index = 0; index < 20; index += 1) {
        gate.drop(`run-${index}`);
      }
      await Promise.all(reviewers);
    });

    it('starts only the implement agents that fit, and says what they wait for', async () => {
      const { gate } = roomed();
      const told: string[] = [];
      let started = 0;
      const agents = Array.from({ length: 8 }, (_, index) =>
        gate
          .admit(jest.fn(), `run-${index}`, agent('implement', 3, told))
          .then(() => (started += 1))
          .catch(() => undefined),
      );
      await flush();
      const text = 'waiting for memory: needs 3.0 GB, 2.0 GB free';
      expect(started).toBe(4);
      expect(told).toEqual([text, text, text, text]);
      expect(gate.startWait('run-4')).toEqual({ code: 'AGENT_PLACE', message: text });
      expect(gate.agentWait('run-7').text).toBe(text);
      expect(gate.startWait('run-0')).toBeNull();
      for (let index = 4; index < 8; index += 1) {
        gate.drop(`run-${index}`);
      }
      await Promise.all(agents);
    });

    it('does not let small setups pass an older large agent, and starts all in order when the room frees', async () => {
      const { gate } = roomed();
      const busy = await gate.admit(jest.fn(), 'busy', agent('implement', 10));
      const order: string[] = [];
      const enter = (key: string, hold: AgentHold | SetupHold): Promise<() => void> =>
        gate.admit(jest.fn(), key, hold).then((release) => {
          order.push(key);
          return release;
        });
      const all = [enter('large', agent('implement', 6)), enter('small-1', setup(0.5)), enter('small-2', setup(0.5))];
      await flush();
      expect(order).toEqual([]);
      expect(gate.startWait('small-1')).toEqual({
        code: 'AGENT_PLACE',
        message: 'waiting for memory: needs 6.0 GB, 4.0 GB free',
      });
      expect(gate.agentWait('small-1').steps).toEqual([]);
      busy();
      await Promise.all(all);
      expect(order).toEqual(['large', 'small-1', 'small-2']);
    });

    it('takes the arrival numbers of its line from the room, so every line shares one sequence', async () => {
      const { gate, room } = roomed();
      const busy = await gate.admit(jest.fn(), 'busy', agent('implement', 14));
      const waiting = [gate.admit(jest.fn(), 'a', agent('implement', 1)), gate.admit(jest.fn(), 'b', setup(1))];
      await flush();
      const checkArrival = room.arrival();
      busy();
      const [first, second] = await Promise.all(waiting);
      // The busy start and the two waiting ones took 1, 2 and 3 from the room.
      expect(checkArrival).toBe(4);
      first();
      second();
    });

    it('holds an agent for a set AGENTS_PARALLEL although the room fits, and not the setup behind it', async () => {
      const { gate } = roomed(2);
      const first = await gate.admit(jest.fn(), 'run-1', agent('plan', 0.3));
      await gate.admit(jest.fn(), 'run-2', agent('plan', 0.3));
      const told: string[] = [];
      let started = false;
      const third = gate.admit(jest.fn(), 'run-3', agent('plan', 0.3, told)).then(() => (started = true));
      const setupStarted = gate.admit(jest.fn(), 'run-4', setup(1));
      await setupStarted;
      await flush();
      const place = 'Waiting for a free agent place (2 of 2 busy)';
      expect(started).toBe(false);
      expect(told).toEqual([place]);
      expect(gate.startWait('run-3')).toEqual({ code: 'AGENT_PLACE', message: place });
      first();
      await third;
      expect(gate.startWait('run-3')).toBeNull();
    });

    it('starts an agent held by a set AGENTS_PARALLEL before the setup behind it that the room refused first', async () => {
      const { gate } = roomed(1);
      const first = await gate.admit(jest.fn(), 'busy', agent('implement', 10));
      const order: string[] = [];
      const enter = (key: string, hold: AgentHold | SetupHold): Promise<() => void> =>
        gate.admit(jest.fn(), key, hold).then((release) => {
          order.push(key);
          return release;
        });
      const second = enter('agent', agent('implement', 10));
      const setupStarted = enter('setup', setup(5));
      await flush();
      expect(order).toEqual([]);
      first();
      const release = await second;
      await flush();
      expect(order).toEqual(['agent']);
      release();
      await setupStarted;
      expect(order).toEqual(['agent', 'setup']);
    });

    describe('a start without a place', () => {
      it('never waits, counts in the room until its release, and does not hold the line', async () => {
        const { gate, room } = roomed();
        await gate.admit(jest.fn(), 'busy', agent('implement', 8));
        void gate.admit(jest.fn(), 'waiting', agent('implement', 7)).catch(() => undefined);
        await flush();
        const told: string[] = [];
        const release = await gate.admit(jest.fn(), 'planner', {
          ...agent('backlog-plan', 2, told),
          withoutPlace: true,
        });
        expect(told).toEqual([]);
        expect(gate.running()).toBe(2);
        expect(room.view()?.freeBytes).toBe(4 * GB);
        release();
        expect(room.view()?.freeBytes).toBe(6 * GB);
        gate.drop('waiting');
      });

      it('counts although the room has no space for it', async () => {
        const { gate, room } = roomed();
        await gate.admit(jest.fn(), 'busy', agent('implement', 13));
        await gate.admit(jest.fn(), 'planner', { ...agent('backlog-plan', 2), withoutPlace: true });
        expect(room.view()?.freeBytes).toBe(0);
        expect(room.ask('next', need(1), 'agent').fits).toBe(false);
      });
    });

    it('joins a start the room already holds without counting it twice or giving it back', async () => {
      const { gate, room } = roomed();
      room.ask('services', need(5), 'agent');
      const release = await gate.admit(jest.fn(), 'run', agent('implement', 5, [], 'services'));
      expect(room.view()?.freeBytes).toBe(9 * GB);
      release();
      expect(room.has('services')).toBe(true);
      expect(room.view()?.freeBytes).toBe(9 * GB);
    });

    describe('what the run is told', () => {
      /** A head of 5 GB waits behind a running start whose container's sample is what the room counts. */
      async function waitingHead(): Promise<{
        gate: ContainerGate;
        work: RunningWork;
        head: Promise<void>;
        told: () => number;
      }> {
        const { gate, work } = roomed();
        let calls = 0;
        gate.onPlaces(() => (calls += 1));
        const busy = await gate.admit(jest.fn(), 'busy', agent('implement', 1, [], 'busy-start'));
        work.start('busy-container', 'agent', { start: 'busy-start', need: need(1) });
        work.sample('busy-container', { cpuPercent: 10, rssBytes: 12 * GB });
        const head = gate.admit(jest.fn(), 'head', agent('implement', 5)).then(() => busy());
        await flush();
        return { gate, work, head, told: () => calls };
      }

      it('tells the place listeners nothing when a wake leaves the head’s words as they were', async () => {
        const { gate, work, head, told } = await waitingHead();
        const words = gate.startWait('head');
        work.sample('busy-container', { cpuPercent: 10, rssBytes: 12.5 * GB });
        work.sample('busy-container', { cpuPercent: 10, rssBytes: 12.04 * GB });
        expect(told()).toBe(0);
        expect(gate.startWait('head')).toEqual(words);
        gate.drop('head');
        await expect(head).rejects.toBeInstanceOf(ContainerDropped);
      });

      it('tells them once when a wake starts the head, and once for a release', async () => {
        const { work, head, told } = await waitingHead();
        work.sample('busy-container', { cpuPercent: 10, rssBytes: 8 * GB });
        await head;
        expect(told()).toBe(2);
      });
    });

    it('forgets the start of a dropped entry in the room', async () => {
      const { gate, room } = roomed();
      await gate.admit(jest.fn(), 'busy', agent('implement', 12));
      const stopped = gate.admit(jest.fn(), 'stopped', agent('implement', 5));
      await flush();
      expect(room.ask('probe', need(1.5), 'setup').fits).toBe(false);
      gate.drop('stopped');
      await expect(stopped).rejects.toBeInstanceOf(ContainerDropped);
      expect(room.ask('probe', need(1.5), 'setup').fits).toBe(true);
    });
  });
});
