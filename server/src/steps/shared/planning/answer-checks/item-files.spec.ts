import { itemFiles } from './item-files';

describe('itemFiles', () => {
  it('reads the files between `files:` and `proof:`', () => {
    expect(itemFiles('Add it - files: a.ts, src/b.ts - proof: a.spec.ts: x')).toEqual(['a.ts', 'src/b.ts']);
  });

  it('reads to the end of an item with no proof', () => {
    expect(itemFiles('Add it - files: a.ts, b.ts')).toEqual(['a.ts', 'b.ts']);
  });

  it('gives none for an item with no files', () => {
    expect(itemFiles('keep: a capability - proof: x')).toEqual([]);
  });
});
