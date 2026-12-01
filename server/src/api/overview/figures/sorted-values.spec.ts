import { median } from '../../stats/units';
import { round } from '../../stats/groups';
import { SortedValues } from './sorted-values';

function plainAverage(values: number[]): number {
  return values.length === 0 ? 0 : round(values.reduce((sum, value) => sum + value, 0) / values.length);
}

describe('SortedValues', () => {
  it('answers the median and the average of the plain list after adds and removes', () => {
    const kept = new SortedValues();
    const plain: number[] = [];
    const steps: ['add' | 'remove', number][] = [
      ['add', 3],
      ['add', 1.25],
      ['add', 3],
      ['add', 10.5],
      ['remove', 3],
      ['add', 0],
      ['remove', 99],
      ['add', 7.125],
      ['remove', 1.25],
      ['remove', 10.5],
      ['remove', 3],
      ['remove', 0],
      ['remove', 7.125],
    ];
    for (const [action, value] of steps) {
      if (action === 'add') {
        kept.add(value);
        plain.push(value);
      } else {
        kept.remove(value);
        const at = plain.indexOf(value);
        if (at >= 0) plain.splice(at, 1);
      }
      expect(kept.median()).toBe(median(plain));
      expect(kept.average()).toBe(plainAverage(plain));
      expect(kept.size).toBe(plain.length);
    }
  });

  it('is empty before any value: no median and an average of 0', () => {
    const kept = new SortedValues();
    expect(kept.median()).toBeNull();
    expect(kept.average()).toBe(0);
  });

  it('rounds an even count median to a whole number as the units do', () => {
    const kept = new SortedValues();
    [1, 2].forEach((value) => kept.add(value));
    expect(kept.median()).toBe(2);
  });
});
