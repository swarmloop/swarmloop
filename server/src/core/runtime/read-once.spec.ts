import { readOnce } from './read-once';

describe('readOnce', () => {
  it('gives every later call the records of the first read', async () => {
    const reads = ['first', 'second'];
    const once = readOnce(async () => reads.shift());

    expect(await once()).toBe('first');
    expect(await once()).toBe('first');
  });
});
