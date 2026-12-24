import type { DurationPart } from './active-duration';
import { activeDurationMs, addActiveVisit, EMPTY_ACTIVE_PARTS } from './active-duration';

function part(step: string, durationMs: number, extra: Partial<DurationPart> = {}): DurationPart {
  return {
    step,
    durationMs,
    stepStartedAt: '2026-10-28T10:01:00.000Z',
    startedAt: '2026-10-28T10:01:00.000Z',
    finishedAt: '2026-10-28T10:01:30.000Z',
    reportMs: 0,
    ...extra,
  };
}

function untimed(step: string, durationMs: number, startedAt: string, finishedAt: string, reportMs = 0): DurationPart {
  return part(step, durationMs, { stepStartedAt: null, startedAt, finishedAt, reportMs });
}

describe('activeDurationMs', () => {
  it('adds each step, the longest code-review reviewer, the report, and the rest of that visit', () => {
    const total = activeDurationMs([
      part('implement', 1_000, { stepStartedAt: '2026-10-28T10:00:00.000Z' }),
      part('code-review-quality', 8_000),
      part('code-review-security', 3_000),
      part('code-review', 11_000, { reportMs: 2_000 }),
      part('pipeline', 500, { stepStartedAt: '2026-10-28T10:02:00.000Z' }),
    ]);

    expect(total).toBe(1_000 + 8_000 + 2_000 + 1_000 + 500);
  });

  it('counts a later code-review visit on its own', () => {
    const total = activeDurationMs([
      part('code-review-quality', 8_000),
      part('code-review', 11_000, { reportMs: 2_000 }),
      part('code-review-quality', 4_000, { stepStartedAt: '2026-10-28T11:00:00.000Z' }),
      part('code-review-security', 1_000, { stepStartedAt: '2026-10-28T11:00:00.000Z' }),
      part('code-review', 9_000, { stepStartedAt: '2026-10-28T11:00:00.000Z', reportMs: 3_000 }),
    ]);

    expect(total).toBe(11_000 + 9_000);
  });

  it('keeps a code-review visit that recorded no separate reviewers', () => {
    expect(activeDurationMs([part('code-review', 4_000)])).toBe(4_000);
  });

  it('leaves an open code-review visit to the live clock', () => {
    expect(
      activeDurationMs([
        part('implement', 1_000, { stepStartedAt: '2026-10-28T10:00:00.000Z' }),
        part('code-review-quality', 8_000),
        part('code-review-security', 3_000),
      ]),
    ).toBe(1_000);
  });

  it('keeps reviewer and report time when the visit row is shorter than that work', () => {
    const total = activeDurationMs([
      part('code-review-quality', 8_000),
      part('code-review-security', 3_000),
      part('code-review', 1_000, { reportMs: 2_000 }),
    ]);

    expect(total).toBe(8_000 + 2_000);
  });

  it('does not match a reviewer to a visit when only one of them stored the visit start', () => {
    const total = activeDurationMs([
      part('code-review-quality', 8_000),
      part('code-review', 1_000, { stepStartedAt: null, reportMs: 500 }),
    ]);

    expect(total).toBe(1_000);
  });

  it('adds the implementation between loop backs and keeps each code-review pass separate', () => {
    const total = activeDurationMs([
      part('implement', 200_000, { stepStartedAt: '2026-10-28T10:27:33.166Z' }),
      part('implement-improve', 50_000, { stepStartedAt: '2026-10-28T10:31:02.727Z' }),
      part('code-review-quality', 409_599, { stepStartedAt: '2026-10-28T10:31:53.641Z' }),
      part('code-review-security', 259_340, { stepStartedAt: '2026-10-28T10:31:53.641Z' }),
      part('code-review', 453_238, { stepStartedAt: '2026-10-28T10:31:53.641Z', reportMs: 42_424 }),
      part('implement', 68_826, { stepStartedAt: '2026-10-28T11:09:56.361Z' }),
      part('implement-improve', 22_418, { stepStartedAt: '2026-10-28T11:11:06.676Z' }),
      part('code-review-quality', 47_840, { stepStartedAt: '2026-10-28T11:11:29.817Z' }),
      part('code-review', 95_449, { stepStartedAt: '2026-10-28T11:11:29.817Z', reportMs: 43_342 }),
    ]);

    expect(total).toBe(200_000 + 50_000 + 453_238 + 68_826 + 22_418 + 95_449);
  });

  it('matches reviewers to a visit by time when no visit start was stored', () => {
    const total = activeDurationMs([
      untimed('code-review-quality', 3_000, '2026-10-28T10:00:01.000Z', '2026-10-28T10:00:04.000Z'),
      untimed('code-review', 5_000, '2026-10-28T10:00:00.000Z', '2026-10-28T10:00:05.000Z', 1_000),
      untimed('implement', 4_000, '2026-10-28T10:10:00.000Z', '2026-10-28T10:10:04.000Z'),
      untimed('code-review-quality', 4_000, '2026-10-28T10:20:01.000Z', '2026-10-28T10:20:05.000Z'),
      untimed('code-review-security', 11_000, '2026-10-28T10:20:01.000Z', '2026-10-28T10:20:12.000Z'),
      untimed('code-review', 12_000, '2026-10-28T10:20:00.000Z', '2026-10-28T10:20:12.000Z', 2_000),
    ]);

    expect(total).toBe(5_000 + 4_000 + 11_000 + 2_000);
  });
});

/** A small seeded generator, so a failing sequence can be run again by its seed. */
function mulberry32(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

function iso(minutes: number, seconds: number): string {
  return new Date(Date.UTC(2026, 9, 28, 10, minutes, seconds)).toISOString();
}

/** Plain steps, code-review rows and their reviewers over several waves, in any row order, timed or not. */
function visitSequence(seed: number): DurationPart[] {
  const next = mulberry32(seed);
  const pick = (count: number) => Math.floor(next() * count);
  const visits: DurationPart[] = [];
  const waves = 1 + pick(3);
  for (let wave = 0; wave < waves; wave++) {
    const started = wave * 10;
    const timed = next() < 0.5;
    const stepStartedAt = (): string | null => (timed && next() < 0.8 ? iso(started, 0) : null);
    visits.push(part('implement', 1_000 * (1 + pick(9)), { stepStartedAt: iso(started, 0) }));
    const rows = [
      part('code-review', 1_000 * (1 + pick(20)), {
        stepStartedAt: stepStartedAt(),
        startedAt: iso(started, 5),
        finishedAt: iso(started, 65),
        reportMs: 500 * pick(8),
      }),
    ];
    for (let reviewer = pick(4); reviewer > 0; reviewer--) {
      rows.push(
        part(`code-review-${reviewer}`, 1_000 * (1 + pick(30)), {
          stepStartedAt: stepStartedAt(),
          startedAt: iso(started, 5 + pick(70)),
          finishedAt: iso(started, 75),
        }),
      );
    }
    for (let left = rows.length; left > 0; left--) {
      visits.push(...rows.splice(pick(left), 1));
    }
  }
  return visits;
}

describe('addActiveVisit', () => {
  it('adds a plain step, a reviewer that comes first and the row that claims it', () => {
    let parts = EMPTY_ACTIVE_PARTS;
    const added: number[] = [];
    for (const visit of [
      part('implement', 1_000),
      part('code-review-quality', 8_000),
      part('code-review', 1_000, { reportMs: 2_000 }),
      part('code-review-security', 9_000),
    ]) {
      const step = addActiveVisit(parts, visit);
      parts = step.parts;
      added.push(step.addedMs);
    }

    expect(added).toEqual([1_000, 0, 10_000, 1_000]);
  });

  it('gives the sum of activeDurationMs at every prefix of a generated visit sequence', () => {
    const differences: { seed: number; prefix: number; folded: number; whole: number }[] = [];
    for (let seed = 1; seed <= 400; seed++) {
      const visits = visitSequence(seed);
      let parts = EMPTY_ACTIVE_PARTS;
      let folded = 0;
      visits.forEach((visit, at) => {
        const step = addActiveVisit(parts, visit);
        parts = step.parts;
        folded += step.addedMs;
        const whole = activeDurationMs(visits.slice(0, at + 1));
        if (folded !== whole) differences.push({ seed, prefix: at + 1, folded, whole });
      });
    }

    expect(differences).toEqual([]);
  });

  it('keeps parts that survive a JSON round trip', () => {
    const visits = visitSequence(7);
    let parts = EMPTY_ACTIVE_PARTS;
    let kept = EMPTY_ACTIVE_PARTS;
    for (const visit of visits) {
      parts = addActiveVisit(parts, visit).parts;
      kept = addActiveVisit(JSON.parse(JSON.stringify(kept)) as typeof kept, visit).parts;
    }

    expect(kept).toEqual(parts);
  });
});
