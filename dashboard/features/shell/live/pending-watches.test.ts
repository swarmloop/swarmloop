import { describe, expect, it } from 'vitest';
import type { RunsQuery } from '@contract/views/run-list';
import { ACTIVE_VIEW } from './run-rows-live';
import { PendingWatches } from './pending-watches';

const DONE_VIEW: RunsQuery = { part: 'done', q: '' };
const WEEK = { range: 'week', tz: -60 };
const DAY = { range: 'day', tz: -60 };

/** A PendingWatches and the count it reported last. */
function tracked(): { pending: PendingWatches; count: () => number } {
  let count = 0;
  const pending = new PendingWatches((level) => {
    count = level;
  });
  return { pending, count: () => count };
}

describe('PendingWatches', () => {
  it('counts a watch asked before connect, and keeps it across a disconnect', () => {
    const { pending, count } = tracked();

    pending.ask('watch', 'run-1');
    // A disconnect calls nothing here; asks made after it add to the count, and the watch stays counted.
    pending.ask('runs', [ACTIVE_VIEW]);

    expect(count()).toBe(2);
  });

  it('counts a re-sent watch once', () => {
    const { pending, count } = tracked();

    pending.ask('watch', 'run-1');
    pending.ask('watch', 'run-1');

    expect(count()).toBe(1);
  });

  it('clears a watch when its answer arrives', () => {
    const { pending, count } = tracked();
    pending.ask('overview', WEEK);

    pending.answer('overview', { range: 'week' });

    expect(count()).toBe(0);
  });

  it('clears a watch when its acknowledgement arrives, even with no answer', () => {
    const { pending, count } = tracked();
    const ack = pending.ask('watch', 'run-1');
    expect(ack).toBeDefined();

    ack?.({ answered: false });

    expect(count()).toBe(0);
  });

  it('ignores the acknowledgement of a watch that a later one replaced', () => {
    const { pending, count } = tracked();
    const first = pending.ask('overview', WEEK);

    pending.ask('overview', DAY);
    first?.({ answered: true });

    expect(count()).toBe(1);
  });

  it('keeps a watch counted when the answer of a replaced query arrives', () => {
    const { pending, count } = tracked();
    pending.ask('overview', WEEK);
    pending.ask('overview', DAY);

    pending.answer('overview', { range: 'week' });
    expect(count()).toBe(1);

    pending.answer('overview', { range: 'day' });
    expect(count()).toBe(0);
  });

  it('clears a replaced watch only by the acknowledgement of its latest emit', () => {
    const { pending, count } = tracked();
    pending.ask('overview', WEEK);
    const latest = pending.ask('overview', DAY);

    pending.answer('overview', { range: 'week' });
    expect(count()).toBe(1);

    latest?.({ answered: false });
    expect(count()).toBe(0);
  });

  it('ignores the answer of a replaced key', () => {
    const { pending, count } = tracked();
    pending.ask('conversation', 'run-1');
    pending.ask('conversation', 'run-2');

    pending.answer('conversation', { key: 'run-1' });
    expect(count()).toBe(1);

    pending.answer('conversation', { key: 'run-2' });
    expect(count()).toBe(0);
  });

  it('drops a watch that a null message unwatches, and counts nothing for it', () => {
    const { pending, count } = tracked();
    pending.ask('overview', WEEK);

    expect(pending.ask('overview', null)).toBeUndefined();

    expect(count()).toBe(0);
  });

  it('clears each runs query by its own answer', () => {
    const { pending, count } = tracked();

    pending.ask('runs', [ACTIVE_VIEW, DONE_VIEW]);
    expect(count()).toBe(2);

    pending.answer('runs', ACTIVE_VIEW);
    expect(count()).toBe(1);

    pending.answer('runs', DONE_VIEW);
    expect(count()).toBe(0);
  });

  it('ignores a flow answer for another run', () => {
    const { pending, count } = tracked();
    pending.ask('watch', 'run-1');

    pending.answer('watch', 'run-2');
    expect(count()).toBe(1);

    pending.answer('watch', 'run-1');
    expect(count()).toBe(0);
  });

  it('counts nothing for the names the server only pushes', () => {
    const { pending, count } = tracked();

    expect(pending.ask('events', { key: 'run-1', step: 'implement' })).toBeUndefined();
    expect(pending.ask('command', { commandId: 'c1' })).toBeUndefined();

    expect(count()).toBe(0);
  });

  it('reports zero once cleared', () => {
    const { pending, count } = tracked();
    pending.ask('watch', 'run-1');
    pending.ask('runs', [ACTIVE_VIEW]);

    pending.clear();

    expect(count()).toBe(0);
  });
});
