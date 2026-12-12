import { RemoteWrites } from './remote-writes';

describe('RemoteWrites', () => {
  it('runs two writes to one row in order even when the first is slow', async () => {
    const writes = new RemoteWrites();
    const order: string[] = [];
    let release: () => void = () => undefined;
    const slow = writes.serial('ann', 'github', async () => {
      await new Promise<void>((resolve) => (release = resolve));
      order.push('first');
    });
    const next = writes.serial('ann', 'github', async () => {
      order.push('second');
    });
    await Promise.resolve();
    expect(order).toEqual([]);
    release();
    await Promise.all([slow, next]);
    expect(order).toEqual(['first', 'second']);
  });

  it('runs the next write after one that failed, and rejects only the failed one', async () => {
    const writes = new RemoteWrites();
    const failed = writes.serial('ann', 'github', () => Promise.reject(new Error('disk full')));
    const next = writes.serial('ann', 'github', () => Promise.resolve('saved'));
    await expect(failed).rejects.toThrow('disk full');
    await expect(next).resolves.toBe('saved');
  });

  it('does not make a row wait for another row', async () => {
    const writes = new RemoteWrites();
    const never = writes.serial('ann', 'github', () => new Promise<void>(() => undefined));
    await expect(writes.serial('ann', 'gitlab', () => Promise.resolve('other host'))).resolves.toBe('other host');
    await expect(writes.serial('bob', 'github', () => Promise.resolve('other login'))).resolves.toBe('other login');
    expect(never).toBeInstanceOf(Promise);
  });

  it('marks pending by login and host', () => {
    const writes = new RemoteWrites();
    writes.mark('ann', 'github');
    expect(writes.has('ann', 'github')).toBe(true);
    expect(writes.has('ann', 'gitlab')).toBe(false);
    expect(writes.has('bob', 'github')).toBe(false);
    writes.clear('ann', 'github');
    expect(writes.has('ann', 'github')).toBe(false);
  });
});
