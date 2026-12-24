import type { Socket } from 'socket.io-client';
import type { DatabaseMeter, Measure } from '../api/database-meter.spec-helpers';
import type { ListPart, ViewPart } from '../contract/views/live';
import { applyListPart, applyViewPart } from '../contract/views/live-parts';
import type { DoneLatelyItem } from '../contract/views/overview/done';
import { published } from './live-clients.spec-helpers';
import type { TestApp } from './test-app';

/** The socket events each open page received, in order: a write is counted per page. */
export class EventLog {
  private readonly received = new Map<string, Array<{ event: string; message: unknown }>>();

  constructor(sockets: Record<string, Socket>) {
    for (const [name, socket] of Object.entries(sockets)) {
      const events: Array<{ event: string; message: unknown }> = [];
      this.received.set(name, events);
      socket.onAny((event: string, message: unknown) => {
        if (event !== 'delivered') events.push({ event, message });
      });
    }
  }

  /** Forgets what was received, so the next write is counted from here. */
  clear(): void {
    for (const events of this.received.values()) events.length = 0;
  }

  /** The messages of one event a page received since the last clear. */
  of(page: string, event: string): unknown[] {
    return (this.received.get(page) ?? []).filter((entry) => entry.event === event).map((entry) => entry.message);
  }
}

/** What a page's messages hold that its last view already had; the first message must be a whole view. */
export function repeatedParts(
  first: Record<string, unknown> | null,
  parts: ViewPart<Record<string, unknown>>[],
): string[] {
  const found: string[] = [];
  let view = first;
  for (const part of parts) {
    if ('view' in part) {
      found.push('a whole view');
      view = part.view;
      continue;
    }
    for (const [name, value] of Object.entries(part.changed)) {
      if (JSON.stringify(view?.[name]) === JSON.stringify(value)) found.push(`${name} unchanged`);
    }
    view = applyViewPart(view, part) ?? view;
  }
  return found;
}

/** The items of a Done lately list that its messages send again though they did not change; a whole list after the first is one too. */
export function repeatedItems(first: DoneLatelyItem[], parts: ListPart<DoneLatelyItem>[]): string[] {
  const found: string[] = [];
  let items = first;
  for (const part of parts) {
    if ('items' in part) {
      found.push('a whole list');
    } else if ('changed' in part) {
      const held = new Map(items.map((item) => [item.key, JSON.stringify(item)]));
      for (const item of part.changed) {
        if (held.get(item.key) === JSON.stringify(item)) found.push(`${item.key} unchanged`);
      }
    }
    items = applyListPart(items, part, (item) => item.key) ?? items;
  }
  return found;
}

/**
 * What the server's database does for `work` while the pages' reads wait: a page reads again only after what the server
 * sent, so the meter holds only what the server does itself.
 */
export async function serverMeasure(
  app: TestApp,
  meter: DatabaseMeter,
  work: () => Promise<void>,
): Promise<Measure<void>> {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const real = global.fetch;
  const reads = jest.spyOn(global, 'fetch').mockImplementation(async (...args) => {
    await gate;
    return real(...args);
  });
  try {
    return await meter.measure(async () => {
      await work();
      await published();
      // The reads the change sets going, the wait log's among them, are part of the change's.
      await app.settled();
    });
  } finally {
    release();
    reads.mockRestore();
  }
}

/** The SQL the server runs for `work`, in order. */
export async function serverStatements(
  app: TestApp,
  meter: DatabaseMeter,
  work: () => Promise<void>,
): Promise<string[]> {
  return (await serverMeasure(app, meter, work)).sources;
}
