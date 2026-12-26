import { REASON } from '../../contract/reasons/reason-words';
import { RunEntity } from '../entities';
import { storedState, writeRunState } from '../run-state';
import { handBackStart, isPlannedRun, isUnclaimedStart, type RowChange, type TaskNoting } from './task-rows';

/** A stored row that BacklogStart or SubtaskAsks left as it is `status` with `code`, belonging to `columns`. */
function row(status: 'waiting' | 'running', code: string, columns: Partial<RunEntity> = {}): RunEntity {
  const run = Object.assign(new RunEntity(), { key: 'PROJ-1', backlogId: 4, parentRunId: null }, columns);
  if (status === 'running') writeRunState(run, { status: 'running', ownerPid: 1, at: '2026-12-26T00:00:00.000Z' });
  else writeRunState(run, { status: 'waiting', reason: { code, message: 'queued for its turn' } });
  return run;
}

/** The row change of the repository, on a row held in memory, and a noting that only runs its change. */
function doors(run: RunEntity): { change: RowChange; noting: TaskNoting } {
  return {
    change: (_key, apply) => {
      apply(run);
      return Promise.resolve(run);
    },
    noting: (_key, change) => change(),
  };
}

describe('handBackStart', () => {
  it('puts a queued backlog task back in its planned wait, with no message', async () => {
    const run = row('waiting', REASON.queued);
    const { change, noting } = doors(run);

    expect(await handBackStart(change, noting, run.key)).toBe(true);

    expect(isPlannedRun(run)).toBe(true);
    expect(storedState(run).reason?.message).toBe('');
  });

  it('puts a queued part back in the wait it had before its start, with no reason', async () => {
    const run = row('waiting', REASON.queued, { backlogId: null, parentRunId: 9 });
    const { change, noting } = doors(run);

    expect(await handBackStart(change, noting, run.key)).toBe(false);

    expect(storedState(run)).toMatchObject({ state: 'waiting', reason: null });
  });

  it.each([
    ['a planned run', row('waiting', REASON.notStarted)],
    ['a working run', row('running', REASON.queued)],
  ])('leaves %s exactly as it was', async (_name, run) => {
    const before = { ...run };
    const { change, noting } = doors(run);

    await handBackStart(change, noting, run.key);

    expect({ ...run }).toEqual(before);
  });
});

describe('isUnclaimedStart', () => {
  it('is true only for a queued row, of a backlog task or of a part, never for a planned or a working row', () => {
    expect(isUnclaimedStart(row('waiting', REASON.queued))).toBe(true);
    expect(isUnclaimedStart(row('waiting', REASON.queued, { parentRunId: 9 }))).toBe(true);
    expect(isUnclaimedStart(row('waiting', REASON.notStarted))).toBe(false);
    expect(isUnclaimedStart(row('running', REASON.queued))).toBe(false);
  });
});
