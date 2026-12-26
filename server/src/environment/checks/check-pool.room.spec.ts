import type { WorkKey } from '../../history/stats/kept-needs';
import { ContainerGate } from '../../sandbox/containers/container-gate';
import { rendererSandbox, servicesFakes, setup } from './check-pool.spec-helpers';

// The folder work is real file I/O, which these specs do not wait for.
jest.mock('../../sandbox/mounts/run-tmp', () => ({
  runTmpDir: (root: string, key: string, unit: string) => `${root}/worktrees/.tmp/${key}/${unit}`,
  prepareRunTmp: (path: string) => Promise.resolve({ hostPath: path, containerPath: '/tmp' }),
}));

const GB = 1024 ** 3;
/** The room of the faked Docker: 9 GB less a reserve of 1 GB. */
const ROOM = 8 * GB;
const SERVICES = { compose: 'compose.yaml', use: { db: {} } };
const WAITING = (need: string, free: string) => `waiting for memory: needs ${need} GB, ${free} GB free`;

/**
 * Checks with a service each, and agents, on one room of 8 GB: the gate and the check line of the real code on a faked
 * Docker. A check's kept need is 2 GB (or what `checkGb` names) and its service's 1 GB. `running()` lists what runs and
 * `peak` is the most their needs ever summed to. A check container runs until `finish(command)`.
 */
async function scene(checkGb: Record<string, number> = {}) {
  const { sandbox } = await rendererSandbox(9);
  const gate = new ContainerGate(undefined, sandbox.room);
  const fakes = servicesFakes();
  const needOf = (command: string) => (checkGb[command] ?? 2) * GB + GB;
  const kept = {
    need: (key: WorkKey) => ({ memoryBytes: key.kind === 'service' ? GB : (checkGb[key.name] ?? 2) * GB, cpus: 1 }),
  };
  const live = new Map<string, number>();
  const tally = { peak: 0 };
  const begin = (name: string, bytes: number) => {
    live.set(name, bytes);
    tally.peak = Math.max(
      tally.peak,
      [...live.values()].reduce((sum, each) => sum + each, 0),
    );
  };
  const latches = new Map<string, { promise: Promise<void>; open: () => void }>();
  const latch = (name: string) => {
    let found = latches.get(name);
    if (!found) {
      let open: () => void = () => undefined;
      found = { promise: new Promise<void>((resolve) => (open = resolve)), open };
      latches.set(name, found);
    }
    return found;
  };
  const pool = setup({
    exits: () => 0,
    limit: { value: 8 },
    room: sandbox.room,
    needs: kept,
    work: sandbox.work,
    services: fakes.services,
    networks: fakes.networks,
    holdClose: (launch) => {
      const command = launch.project?.shell ?? '';
      begin(command, needOf(command));
      latch(`up ${command}`).open();
      return latch(`finish ${command}`).promise.then(() => void live.delete(command));
    },
  });
  /** An agent that asks the gate for a start of `gb` GB. `admitted` resolves with what gives it back. */
  const agent = (key: string, gb: number) => {
    const told: string[] = [];
    const state = { admitted: false };
    const hold = {
      step: 'implement',
      onWait: (text: string) => told.push(text),
      need: { memoryBytes: gb * GB, cpus: 0 },
    };
    const admitted = gate
      .admit(() => undefined, key, hold)
      .then((release) => {
        state.admitted = true;
        begin(`agent ${key}`, gb * GB);
        return () => {
          live.delete(`agent ${key}`);
          release();
        };
      });
    return { told, state, admitted };
  };
  const waits = (key: string) => pool.logs.filter((log) => log.key === key).map((log) => (log.body ?? '').trimEnd());
  return {
    ...pool,
    sandbox,
    agent,
    waits,
    tally,
    running: () => [...live.keys()],
    up: (command: string) => latch(`up ${command}`).promise,
    finish: (command: string) => latch(`finish ${command}`).open(),
  };
}

describe('CheckPool in the room of the machine', () => {
  it('never goes over the room by the needs of one implement agent and the checks with services beside it', async () => {
    const world = await scene();
    const release = await world.agent('run-1', 3).admitted;
    const all = world.pool.runAll(world.input, 'a1', [world.repoOf(['c1', 'c2', 'c3'], undefined, SERVICES)]);
    await world.up('c1');
    // 3 GB of the agent and 3 GB of a check and its service: a second check would make 9 GB of 8.
    expect(world.running()).toEqual(['agent run-1', 'c1']);
    expect(world.waits('r1')).toContain(WAITING('3.0', '2.0'));
    world.finish('c1');
    await world.up('c2');
    expect(world.running()).toEqual(['agent run-1', 'c2']);
    release();
    await world.up('c3');
    expect(world.running().sort()).toEqual(['c2', 'c3']);
    world.finish('c2');
    world.finish('c3');
    await all;
    expect(world.tally.peak).toBeLessThanOrEqual(ROOM);
    expect(world.tally.peak).toBe(6 * GB);
  });

  it('gives an older large agent its room although checks keep coming', async () => {
    const world = await scene();
    const order: string[] = [];
    const first = world.pool.runAll(world.inputOf('r1'), 'a1', [world.repoOf(['c0'], undefined, SERVICES)]);
    await world.up('c0');
    order.push('c0');
    const big = world.agent('big', 6);
    expect(big.told).toEqual([WAITING('6.0', '5.0')]);
    // The checks come after the agent: 3 GB would fit in the 5 GB free, but the agent keeps its 6 GB.
    const later = world.pool.runAll(world.inputOf('r2'), 'a2', [world.repoOf(['d1', 'd2'], undefined, SERVICES)]);
    expect(world.waits('r2')).toEqual([WAITING('3.0', '0.0'), WAITING('3.0', '0.0')]);
    world.finish('c0');
    const release = await big.admitted;
    order.push('agent');
    await first;
    expect(world.running()).toEqual(['agent big']);
    expect(world.waits('r2').at(-1)).toBe(WAITING('3.0', '2.0'));
    release();
    await Promise.all([world.up('d1'), world.up('d2')]);
    order.push('d1', 'd2');
    expect(order).toEqual(['c0', 'agent', 'd1', 'd2']);
    world.finish('d1');
    world.finish('d2');
    await later;
    expect(world.tally.peak).toBeLessThanOrEqual(ROOM);
  });

  it('does not let agents that arrive after an older check waiting for memory pass it', async () => {
    const world = await scene();
    const running = world.agent('run', 6);
    const release = await running.admitted;
    const all = world.pool.runAll(world.input, 'a1', [world.repoOf(['c1'], undefined, SERVICES)]);
    expect(world.waits('r1')).toEqual([WAITING('3.0', '2.0')]);
    // The agent needs 0.3 GB and 2 GB are free, but the check ahead of it keeps its 3 GB.
    const small = world.agent('small', 0.3);
    expect(small.told).toEqual([WAITING('0.3', '0.0')]);
    expect(small.state.admitted).toBe(false);
    release();
    await world.up('c1');
    await small.admitted;
    world.finish('c1');
    await all;
    expect(world.tally.peak).toBeLessThanOrEqual(ROOM);
  });

  it('counts a check container whose sample grows over its need, and gives the room back when it falls', async () => {
    const world = await scene();
    const first = world.pool.runAll(world.inputOf('r1'), 'a1', [world.repoOf(['c1'], undefined, SERVICES)]);
    await world.up('c1');
    const container = world.names[0] ?? '';
    world.sandbox.work.sample(container, { cpuPercent: 1, rssBytes: 7 * GB });
    const second = world.pool.runAll(world.inputOf('r2'), 'a2', [world.repoOf(['c2'], undefined, SERVICES)]);
    expect(world.waits('r2')).toEqual([WAITING('3.0', '1.0')]);
    world.sandbox.work.sample(container, { cpuPercent: 1, rssBytes: 1 * GB });
    await world.up('c2');
    expect(world.running()).toEqual(['c1', 'c2']);
    world.finish('c1');
    world.finish('c2');
    await Promise.all([first, second]);
  });

  it('starts a need larger than the machine alone when nothing runs, and it ends', async () => {
    const world = await scene({ huge: 20 });
    const release = await world.agent('run', 1).admitted;
    const repo = world.repoOf(['huge'], undefined, SERVICES);
    const all = world.pool.runAll(world.input, 'a1', [repo]);
    expect(world.waits('r1')).toEqual([WAITING('21.0', '7.0')]);
    release();
    await world.up('huge');
    expect(world.running()).toEqual(['huge']);
    world.finish('huge');
    await all;
    expect(repo.results[0]?.exitCode).toBe(0);
    expect(world.running()).toEqual([]);
  });
});
