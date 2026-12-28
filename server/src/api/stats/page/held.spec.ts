import type { RunSummary } from '../../../contract/views/run-summary';
import type { LiveChange } from '../../../live/change';
import type { PeriodFigures } from '../../../history/stats/page/period-figures';
import { HeldPeriods, type PeriodSlot } from './held';
import { periodWindows } from './rows';

const NOW = Date.parse('2026-11-05T12:00:00.000Z');
const TODAY = periodWindows('1d', 0, NOW);
const CURRENT = TODAY.current;
const PREVIOUS = TODAY.previous as NonNullable<typeof TODAY.previous>;

/** A run row of the run list: its start, its parent and its state. */
function row(key: string, createdAt: string, extra: Partial<RunSummary> = {}): RunSummary {
  return { key, createdAt, state: 'running', ...extra } as RunSummary;
}

const TODAY_RUN = row('today', '2026-11-05T10:00:00.000Z');
const YESTERDAY_RUN = row('yesterday', '2026-11-04T10:00:00.000Z', { status: 'done', state: 'done' });
const ROWS = [TODAY_RUN, YESTERDAY_RUN];

/** A held period set with a counter of the reads each slot made. */
function periods() {
  const held = new HeldPeriods();
  const reads: Record<PeriodSlot, number> = { current: 0, previous: 0 };
  const offer = (slot: PeriodSlot) =>
    held.offer(slot, slot === 'current' ? CURRENT : PREVIOUS, async () => {
      reads[slot] += 1;
      return {} as PeriodFigures;
    });
  return { held, reads, offer };
}

/** Reads both slots once, so each one is held. */
async function warm(offer: (slot: PeriodSlot) => Promise<PeriodFigures>): Promise<void> {
  await offer('current');
  await offer('previous');
}

const run = (key: string, columns: string[]): LiveChange => ({ kind: 'run', key, columns });

describe('HeldPeriods', () => {
  it('reads the current window again after a change of a run started today, and not the period before', async () => {
    const { held, reads, offer } = periods();
    await warm(offer);
    held.observe([run('today', ['state'])], ROWS);
    await warm(offer);

    expect(reads).toEqual({ current: 2, previous: 1 });
  });

  it('reads the previous window again after a change of a run started yesterday', async () => {
    const { held, reads, offer } = periods();
    await warm(offer);
    held.observe([run('yesterday', ['status'])], ROWS);
    await warm(offer);

    expect(reads).toEqual({ current: 1, previous: 2 });
  });

  it('reads nothing for a running run whose spend or estimate changes', async () => {
    const { held, reads, offer } = periods();
    await warm(offer);
    held.observe(
      [run('today', ['spentUsd']), { kind: 'visit', key: 'today', step: 'implement' }, run('today', ['eta'])],
      ROWS,
    );
    await warm(offer);

    expect(reads).toEqual({ current: 1, previous: 1 });
  });

  it('reads a done run again when its spend or a visit of it changes', async () => {
    const { held, reads, offer } = periods();
    await warm(offer);
    held.observe([{ kind: 'visit', key: 'yesterday', step: 'implement' }], ROWS);
    await warm(offer);

    expect(reads).toEqual({ current: 1, previous: 2 });
  });

  it('reads a run done by its status again when its visit changes, even while it waits for its merge', async () => {
    const waiting = [row('merging', '2026-11-04T10:00:00.000Z', { status: 'done', state: 'waiting' })];
    const { held, reads, offer } = periods();
    await warm(offer);
    held.observe([{ kind: 'visit', key: 'merging', step: 'implement' }], waiting);
    await warm(offer);

    expect(reads).toEqual({ current: 1, previous: 2 });
  });

  it("reads the window of a part's epic too, when a change moves the part", async () => {
    const { held, reads, offer } = periods();
    const rows = [
      row('epic-yesterday', '2026-11-04T08:00:00.000Z'),
      row('part-late', '2026-11-05T00:30:00.000Z', { parentKey: 'epic-yesterday' }),
    ];
    await warm(offer);
    held.observe([run('part-late', ['state'])], rows);
    await warm(offer);

    expect(reads).toEqual({ current: 2, previous: 2 });
  });

  it('reads both windows again when a run is removed', async () => {
    const { held, reads, offer } = periods();
    await warm(offer);
    held.observe([{ kind: 'removed', key: 'today' }], ROWS);
    await warm(offer);

    expect(reads).toEqual({ current: 2, previous: 2 });
  });

  it('reads both windows again when a return moves a run with no row in the run list', async () => {
    const { held, reads, offer } = periods();
    await warm(offer);
    held.observe([{ kind: 'loop', key: 'unknown' }], ROWS);
    await warm(offer);

    expect(reads).toEqual({ current: 2, previous: 2 });
  });

  it('keeps the held figures of a window, and drops them when cleared', async () => {
    const { held, reads, offer } = periods();
    await warm(offer);
    held.clear();
    await warm(offer);

    expect(reads).toEqual({ current: 2, previous: 2 });
  });
});
