import type { LogPage } from '@contract/api';
import { describe, expect, it, vi } from 'vitest';
import type { LiveLog, LiveLogPart } from '@contract/views/live';
import type { ShownLog } from '@contract/views/live-parts';
import { LogFollower } from './log-follower';

const part = (at: number, text: string, command?: number): LiveLogPart => ({
  key: 'run-1',
  step: 'implement',
  ...(command === undefined ? {} : { command }),
  at,
  text,
});

type Tail = LogPage | null;

function follower(read: (command: number | undefined) => Promise<Tail>) {
  const shown: { logs: ShownLog[] } = { logs: [] };
  const reads: Array<number | undefined> = [];
  const instance = new LogFollower(
    (logs) => void (shown.logs = logs),
    (_key, _step, command) => {
      reads.push(command);
      return read(command);
    },
  );
  const bodyOf = (command?: number) => shown.logs.find((item) => item.command === command)?.text;
  const noteOf = (command?: number) => shown.logs.find((item) => item.command === command)?.body;
  return { instance, reads, bodyOf, noteOf };
}

/** A read that answers when the spec says so. */
function held() {
  let answer: (tail: Tail) => void = () => undefined;
  const read = () => new Promise<Tail>((resolve) => (answer = resolve));
  return { read, answer: (tail: Tail) => answer(tail) };
}

/** Lets the promises of a finished read run. */
async function settle(): Promise<void> {
  for (let turn = 0; turn < 10; turn++) {
    await Promise.resolve();
  }
}

describe('LogFollower', () => {
  it('appends parts that follow each other and reads nothing', () => {
    const { instance, reads, bodyOf } = follower(async () => null);
    instance.take(part(0, 'one\n'));
    instance.take(part(4, 'two\n'));
    expect(bodyOf()).toBe('one\ntwo\n');
    expect(reads).toEqual([]);
  });

  it('reads the tail once on a gap, then applies the parts queued meanwhile', async () => {
    const wait = held();
    const { instance, reads, bodyOf } = follower(wait.read);
    instance.take(part(12, 'four\n'));
    instance.take(part(17, 'five\n'));
    instance.take(part(22, 'six\n'));
    expect(reads).toEqual([undefined]);
    wait.answer({ text: 'two\nthree\n', from: 7, length: 17, messages: [] });
    await settle();
    expect(bodyOf()).toBe('two\nthree\nfive\nsix\n');
    expect(reads).toHaveLength(1);
  });

  it('does not repeat what the tail already holds', async () => {
    const wait = held();
    const { instance, bodyOf } = follower(wait.read);
    instance.take(part(10, 'late\n'));
    instance.take(part(15, 'later\n'));
    wait.answer({ text: 'a\nb\nlate\n', from: 6, length: 15, messages: [] });
    await settle();
    expect(bodyOf()).toBe('a\nb\nlate\nlater\n');
  });

  it('shows the same log as a client that watched from the start', async () => {
    const watching = follower(async () => null);
    const joining = follower(async () => ({ text: 'one\ntwo\n', from: 0, length: 8, messages: [] }));
    const parts = [part(0, 'one\n'), part(4, 'two\n'), part(8, 'three\n'), part(14, 'four\n')];
    parts.forEach((entry) => watching.instance.take(entry));
    parts.slice(2).forEach((entry) => joining.instance.take(entry));
    await settle();
    expect(joining.bodyOf()).toBe(watching.bodyOf());
  });

  it('starts no second read for a gap during a read, and one more for a part still past the answer', async () => {
    const answers: Array<(tail: Tail) => void> = [];
    const { instance, reads, bodyOf } = follower(() => new Promise<Tail>((resolve) => answers.push(resolve)));
    instance.take(part(10, 'a\n'));
    instance.take(part(40, 'far\n'));
    expect(reads).toHaveLength(1);
    answers[0]({ text: 'x\n', from: 8, length: 10, messages: [] });
    await settle();
    expect(bodyOf()).toBe('x\na\n');
    instance.take(part(46, 'next\n'));
    expect(reads).toHaveLength(2);
    answers[1]({ text: 'y\n', from: 44, length: 46, messages: [] });
    await settle();
    expect(bodyOf()).toBe('y\nnext\n');
  });

  it('leaves the log to the next part when the read fails', async () => {
    const answers: Array<() => void> = [];
    const read = vi.fn(
      () =>
        new Promise<Tail>((resolve, reject) => {
          answers.push(() => reject(new Error('down')));
          void resolve;
        }),
    );
    const { instance, bodyOf } = follower(read);
    instance.take(part(10, 'a\n'));
    answers[0]();
    await settle();
    expect(bodyOf()).toBeUndefined();
    instance.take(part(0, 'fresh\n'));
    expect(bodyOf()).toBe('fresh\n');
  });

  it('keeps a log per command and shows a note in place of the text', () => {
    const { instance, bodyOf, noteOf } = follower(async () => null);
    instance.take(part(0, 'lint\n', 0));
    instance.take(part(0, 'tests\n', 1));
    const note: LiveLog = { key: 'run-1', step: 'implement', command: 1, body: 'waiting\n' };
    instance.take(note);
    expect(noteOf(1)).toBe('waiting\n');
    expect(bodyOf(0)).toBe('lint\n');
  });

  it('drops the logs and the answer of a read that was on its way when the page watches another run', async () => {
    const wait = held();
    const { instance, bodyOf } = follower(wait.read);
    instance.take(part(10, 'a\n'));
    instance.reset();
    wait.answer({ text: 'x\n', from: 8, length: 10, messages: [] });
    await settle();
    expect(bodyOf()).toBeUndefined();
  });
});
