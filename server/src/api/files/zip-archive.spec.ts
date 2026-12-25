import { zipOf } from './zip-archive';
import { bytesOf, unzip } from './zip-archive.spec-helpers';

const file = (name: string, data: Buffer) => ({ name, read: () => Promise.resolve(data) });

describe('zipOf', () => {
  it('writes every file with its name, inflated data and crc', async () => {
    const files = [
      file('index.html', Buffer.from('<h1>report</h1>'.repeat(50))),
      file('img/é ü.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 255, 7])),
      file('empty.txt', Buffer.alloc(0)),
    ];
    const read = unzip(await bytesOf(zipOf(files)));
    expect(read.map((entry) => entry.name)).toEqual(['index.html', 'img/é ü.png', 'empty.txt']);
    expect(read[0].data.equals(Buffer.from('<h1>report</h1>'.repeat(50)))).toBe(true);
    expect(read[1].data.equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 255, 7]))).toBe(true);
    expect(read[2].data).toHaveLength(0);
    expect(read.every((entry) => entry.crcMatches)).toBe(true);
  });

  it('stores pictures, videos and zips as they are and deflates the rest', async () => {
    const text = Buffer.from('a'.repeat(4000));
    const archive = await bytesOf(zipOf([file('a.webm', text), file('a.txt', text)]));
    // The stored file holds its bytes whole; the deflated one is far shorter than its data.
    expect(archive.length).toBeGreaterThan(4000);
    expect(archive.length).toBeLessThan(4000 + 600);
    expect(unzip(archive).map((entry) => entry.data.equals(text))).toEqual([true, true]);
  });

  it('reads a file only when the archive reaches it', async () => {
    const reads: string[] = [];
    const lazy = (name: string) => ({
      name,
      read: () => {
        reads.push(name);
        return Promise.resolve(Buffer.from(name));
      },
    });
    const pieces = zipOf([lazy('one.txt'), lazy('two.txt')]);
    await pieces.next();
    expect(reads).toEqual(['one.txt']);
    for await (const piece of pieces) void piece;
    expect(reads).toEqual(['one.txt', 'two.txt']);
  });

  it('writes the same bytes for the same files', async () => {
    const files = [file('a.txt', Buffer.from('a'))];
    expect((await bytesOf(zipOf(files))).equals(await bytesOf(zipOf(files)))).toBe(true);
  });

  it('writes an archive of no files as the end record alone', async () => {
    expect(await bytesOf(zipOf([]))).toHaveLength(22);
  });
});
