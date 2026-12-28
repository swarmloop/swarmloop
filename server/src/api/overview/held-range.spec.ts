import { HeldRange } from './held-range';

describe('HeldRange', () => {
  it('reads once for a key until a change moves what the reads count', async () => {
    const held = new HeldRange<number>(() => true);
    let reads = 0;
    const read = async () => ++reads;

    expect([await held.of('week', read), await held.of('week', read)]).toEqual([1, 1]);
    held.observe([], []);

    expect(await held.of('week', read)).toBe(2);
  });

  it('keeps no read that a change overtook, so the next ask reads again', async () => {
    const held = new HeldRange<string>(() => true);
    let release: () => void = () => undefined;
    const slow = held.of('week', () => new Promise((resolve) => (release = () => resolve('before the change'))));
    held.observe([], []);
    release();

    expect(await slow).toBe('before the change');
    expect(await held.of('week', async () => 'after the change')).toBe('after the change');
  });

  it('drops the reads a pass did not ask for, and keeps the ones it did', async () => {
    const held = new HeldRange<string>(() => false);
    await held.of('last week', async () => 'old');
    held.endPass();
    await held.of('this week', async () => 'new');
    held.endPass();

    expect(await held.of('last week', async () => 'read again')).toBe('read again');
    expect(await held.of('this week', async () => 'not read')).toBe('new');
  });

  it('keeps the held reads for a batch the rule says moves nothing', async () => {
    const held = new HeldRange<number>(() => false);
    await held.of('week', async () => 1);
    held.observe([], []);

    expect(await held.of('week', async () => 2)).toBe(1);
  });

  it('drops every read when cleared', async () => {
    const held = new HeldRange<number>(() => false);
    await held.of('week', async () => 1);
    held.clear();

    expect(await held.of('week', async () => 2)).toBe(2);
  });
  it('reads again only the keys a change moves, and keeps the others', async () => {
    const held = new HeldRange<number>(() => true);
    let reads = 0;
    const read = async () => ++reads;
    await held.of('today', read);
    await held.of('yesterday', read);
    held.observe([], [], (key) => key === 'today');

    expect(await held.of('today', read)).toBe(3);
    expect(await held.of('yesterday', read)).toBe(2);
  });

  it('keeps a read under way for a key the change does not move', async () => {
    const held = new HeldRange<string>(() => true);
    let release: () => void = () => undefined;
    const slow = held.of('yesterday', () => new Promise((resolve) => (release = () => resolve('before the change'))));
    held.observe([], [], (key) => key === 'today');
    release();

    expect(await slow).toBe('before the change');
    expect(await held.of('yesterday', async () => 'read again')).toBe('before the change');
  });
});
