import { inflateSync } from 'zlib';
import { BAND_ROWS, pngOf } from './png';

describe('pngOf', () => {
  it('writes a PNG of the asked size', () => {
    const bytes = pngOf(20, 10);
    expect([bytes.readUInt32BE(16), bytes.readUInt32BE(20)]).toEqual([20, 10]);
  });

  it('paints horizontal bands of different greys, so a scroll place can be seen', () => {
    const bytes = pngOf(4, BAND_ROWS * 2);
    const start = bytes.indexOf('IDAT') + 4;
    const end = bytes.indexOf('IEND') - 4;
    const rows = inflateSync(bytes.subarray(start, end - 4));
    const stride = 5;
    const grey = (row: number): number => rows[row * stride + 1] ?? -1;
    expect(grey(0)).toBe(grey(BAND_ROWS - 1));
    expect(grey(BAND_ROWS)).not.toBe(grey(0));
  });
});
