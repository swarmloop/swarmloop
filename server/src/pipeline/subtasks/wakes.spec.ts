import type { Logger } from '@nestjs/common';
import type { RunEntity } from '../../history/entities';
import { writeRunState } from '../../history/run-state';
import { REASON } from '../../contract/states/run-state';
import { ERROR_CODES } from '../../contract/reasons/error-codes';
import { stoppedReason } from '../../steps/step-error-end';
import { SubtaskWakes } from './wakes';
import type { StopHolder } from '../planner/stops/stop-holder';

const RECORD = 'epic_stopped_tasks';

type Row = { name: string; step: string; change: Parameters<typeof writeRunState>[1] };

const waiting = (code: string) => ({ status: 'waiting', reason: { code, message: 'waits' } });

/** One part per way a part can be when a person stops the epic. */
const PARTS: Row[] = [
  { name: 'working', step: 'implement', change: { status: 'running' } },
  { name: 'ci', step: 'pipeline', change: waiting(REASON.ciTimeout) },
  { name: 'main', step: 'implement', change: waiting(REASON.waitsForMain) },
  { name: 'task', step: 'implement', change: waiting(ERROR_CODES.SUBTASKS_RUNNING) },
  { name: 'merged', step: 'pipeline', change: { status: 'done', merge: { merged: {} } } },
  { name: 'merge-wait', step: 'pipeline', change: { status: 'done' } },
  { name: 'skipped', step: 'implement', change: { status: 'done', reason: { code: REASON.skipped, message: 'x' } } },
  { name: 'failed', step: 'implement', change: { status: 'failed' } },
  { name: 'not-launched', step: 'requirements', change: { status: 'waiting' } },
];

const STOPPED_BY_THE_STOP = ['working', 'ci', 'main', 'task'];

function partsWith(rows: Row[]): RunEntity[] {
  return rows.map(({ name, step, change }, index) => {
    const run = { id: index + 1, key: name, currentStep: step } as RunEntity;
    writeRunState(run, change);
    return run;
  });
}

type Holder = { hold: (run: RunEntity) => Promise<void> };

/** The keys whose submit fails, and the keys whose run is already gone. */
interface Removals {
  failing?: string[];
  gone?: string[];
}

function wakesWith(
  children: RunEntity[],
  holder: Holder = { hold: async () => undefined },
  parentRun: RunEntity | null = null,
  removals: Removals = {},
) {
  const bodies = new Map<string, string>();
  const warnings: string[] = [];
  const submitted: { kind: string; key: string; actor?: string }[] = [];
  const resumed: { key: string; by: string }[] = [];
  const documents = {
    latestBody: async (_key: string, kind: string) => bodies.get(kind) ?? null,
    latestDocument: async (_key: string, kind: string) => (bodies.has(kind) ? { id: 1, body: bodies.get(kind) } : null),
    putDocument: async (_run: RunEntity, kind: string, body: string) => void bodies.set(kind, body),
  };
  const wakes = new SubtaskWakes(
    {
      childRuns: async () => children,
      childLines: async () => children,
      findRun: async (key: string) =>
        removals.gone?.includes(key) ? null : (children.find((child) => child.key === key) ?? null),
      findById: async () => parentRun,
    } as never,
    {
      submit: async (kind: string, key: string, _input: unknown, options: { actor?: string }) => {
        if (removals.failing?.includes(key)) throw new Error(`${key} could not be ${kind}d`);
        submitted.push({ kind, key, actor: options?.actor });
      },
    } as never,
    {
      resume: async (run: RunEntity, options: { by: string }) => void resumed.push({ key: run.key, by: options.by }),
    } as never,
    { latestVisits: async () => new Map() } as never,
    documents as never,
    { log: () => undefined, warn: (message: string) => void warnings.push(message) } as unknown as Logger,
    {
      start: async (_run: RunEntity, _record: unknown, send: () => Promise<unknown>) => (await send(), 'sent'),
    } as never,
    holder as StopHolder,
  );
  return { wakes, bodies, submitted, resumed, warnings };
}

const lines = (body: string | undefined): string[] => (body ?? '').split('\n').filter(Boolean);

describe('SubtaskWakes', () => {
  const parent = { id: 99, key: 'epic' } as RunEntity;

  it("records every part an epic's Stop stops, a part that waits on CI included, and stops each part that is not skipped", async () => {
    const world = wakesWith(partsWith(PARTS));

    await world.wakes.stopAll(parent, 'ana');

    expect(lines(world.bodies.get(RECORD))).toEqual(STOPPED_BY_THE_STOP);
    expect(world.submitted.map((call) => call.key)).toEqual(
      PARTS.map((part) => part.name).filter((n) => n !== 'skipped'),
    );
    expect(world.submitted.every((call) => call.kind === 'stop' && call.actor === 'ana')).toBe(true);
  });

  it('keeps what an earlier Stop recorded', async () => {
    const world = wakesWith(partsWith(PARTS));
    world.bodies.set(RECORD, 'earlier');

    await world.wakes.stopAll(parent, 'ana');

    expect(lines(world.bodies.get(RECORD))).toEqual(['earlier', ...STOPPED_BY_THE_STOP]);
  });

  it('removes the other parts when one is already gone', async () => {
    const parts = partsWith([
      { name: 'gone', step: 'implement', change: { status: 'done' } },
      { name: 'working', step: 'implement', change: { status: 'running' } },
    ]);
    const world = wakesWith(parts, undefined, undefined, { failing: ['gone'], gone: ['gone'] });

    await world.wakes.removeAll(parent);

    expect(world.submitted.map((call) => call.key)).toEqual(['working']);
  });

  it('throws a removal that fails for a part that still exists', async () => {
    const world = wakesWith(
      partsWith([{ name: 'working', step: 'implement', change: { status: 'running' } }]),
      undefined,
      undefined,
      {
        failing: ['working'],
      },
    );

    await expect(world.wakes.removeAll(parent)).rejects.toThrow('working could not be removed');
  });

  it("a person's Resume of the epic brings back exactly the recorded parts", async () => {
    const stopped = PARTS.map(({ name, step }) => ({
      name,
      step,
      change: { status: 'stopped', reason: stoppedReason('ana') },
    }));
    const world = wakesWith(partsWith(stopped));
    world.bodies.set(RECORD, STOPPED_BY_THE_STOP.join('\n'));

    await world.wakes.resumeStopped(parent);

    expect(world.resumed).toEqual(STOPPED_BY_THE_STOP.map((key) => ({ key, by: 'person' })));
    expect(world.bodies.get(RECORD)).toBe('');
  });

  it('hands a run that left running to the holder, and logs a holder that throws without failing the wake-up', async () => {
    const failed = partsWith([{ name: 'failed', step: 'implement', change: { status: 'failed' } }]);
    const held: string[] = [];
    const recording = wakesWith(failed, {
      hold: async (run) => {
        held.push(run.key);
      },
    });
    await recording.wakes.notifyParent('failed');
    expect(held).toEqual(['failed']);
  });

  it('still tells the parent of a part when the holder throws, and logs the holder failure', async () => {
    const epic = { id: 99, key: 'epic', currentStep: 'implement' } as RunEntity;
    writeRunState(epic, waiting(ERROR_CODES.SUBTASK_BLOCKED));
    const [part] = partsWith([{ name: 'failed', step: 'implement', change: { status: 'failed' } }]);
    part.parentRunId = epic.id;
    const broken = wakesWith(
      [part],
      {
        hold: async () => {
          throw new Error('the chat is gone');
        },
      },
      epic,
    );

    await expect(broken.wakes.notifyParent('failed')).resolves.toBeUndefined();

    expect(broken.resumed).toEqual([{ key: 'epic', by: 'machine' }]);
    expect(broken.warnings).toEqual(['failed was not held: the chat is gone']);
  });
});

describe('the epic pass between passes', () => {
  const epic = (code: string): RunEntity => {
    const run = { id: 1, key: 'epic', currentStep: 'implement' } as RunEntity;
    writeRunState(run, waiting(code));
    return run;
  };

  it('is due while the epic waits for its parts, and not while its own question holds it', () => {
    const { wakes } = wakesWith([]);
    expect(wakes.passDue(epic(ERROR_CODES.SUBTASKS_RUNNING))).toBe(true);
    expect(wakes.passDue(epic(ERROR_CODES.SUBTASK_WAITING))).toBe(true);
    expect(wakes.passDue(epic('NEEDS_ANSWERS'))).toBe(false);
  });
});
