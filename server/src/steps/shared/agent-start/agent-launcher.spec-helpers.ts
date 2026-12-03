import { EventEmitter } from 'events';
import { PassThrough } from 'stream';
import type { StepEventDraft } from '../../../contract/steps/step-events';

/** A child that stays up until a spec ends it, or until the runner kills it. */
function controlled() {
  const child = new EventEmitter();
  const stdout = new PassThrough();
  const exit = (code: number): void => {
    child.emit('close', code);
  };
  const kill = jest.fn(() => {
    setImmediate(() => exit(1));
    return true;
  });
  return Object.assign(child, { stdout, stderr: new PassThrough(), containerName: 'box', kill, exit });
}

export type Child = ReturnType<typeof controlled>;

/** A spawn fake that makes controlled children. `nth(count)` resolves with the child that makes the count. */
export function spawnedChildren() {
  const children: Child[] = [];
  const waiters: { count: number; resolve: (child: Child) => void }[] = [];
  const spawn = jest.fn(() => {
    const child = controlled();
    children.push(child);
    for (const waiter of waiters.filter((entry) => entry.count === children.length)) waiter.resolve(child);
    return Promise.resolve(child);
  });
  const nth = (count: number): Promise<Child> =>
    children.length >= count
      ? Promise.resolve(children[count - 1])
      : new Promise<Child>((resolve) => waiters.push({ count, resolve }));
  return { children, spawn, nth };
}

/** A step-event sink that keeps the events. `next(match)` resolves with the first recorded event that matches. */
export function recordedEvents() {
  const events: StepEventDraft[] = [];
  const waiters: { match: (event: StepEventDraft) => boolean; resolve: (event: StepEventDraft) => void }[] = [];
  const sink = (event: StepEventDraft): Promise<void> => {
    events.push(event);
    for (const waiter of waiters.filter((entry) => entry.match(event))) waiter.resolve(event);
    return Promise.resolve();
  };
  const next = (match: (event: StepEventDraft) => boolean): Promise<StepEventDraft> => {
    const recorded = events.find(match);
    return recorded ? Promise.resolve(recorded) : new Promise((resolve) => waiters.push({ match, resolve }));
  };
  return { events, sink, next };
}
