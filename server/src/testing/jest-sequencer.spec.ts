import { resolve } from 'node:path';

type SpecFile = { path: string; context: { config: { rootDir: string } } };
type Sequencer = {
  shard(tests: SpecFile[], options: { shardIndex: number; shardCount: number }): SpecFile[];
  sort(tests: SpecFile[]): SpecFile[];
};

/* eslint-disable @typescript-eslint/no-require-imports -- CommonJS files that Jest and the reporter load by path */
const root = resolve(__dirname, '../..');
// The sequencer is loaded from the path that server/jest.config.js gives it, so these cases fail when the config
// stops pointing at it.
const { testSequencer } = require('../../jest.config.js') as { testSequencer: string };
const TimedSequencer = require(testSequencer.replace('<rootDir>', root)) as new () => Sequencer;
const specTimes = require('../../spec-times.json') as Record<string, number>;
const { specKey } = require('../../../scripts/spec-key.cjs') as { specKey: (root: string, path: string) => string };
const PARTS = 5;

function specOf(key: string): SpecFile {
  return { path: resolve(root, key), context: { config: { rootDir: root } } };
}

/** The parts Jest's --shard=1/5 .. 5/5 give to a list of spec files. */
function partsOf(files: SpecFile[]): SpecFile[][] {
  const sequencer = new TimedSequencer();
  return Array.from({ length: PARTS }, (_, index) =>
    sequencer.shard(files, { shardIndex: index + 1, shardCount: PARTS }),
  );
}

const listed = Object.keys(specTimes).map(specOf);

describe('the sequencer of the server suite', () => {
  it('puts every spec file into exactly one part', () => {
    const placed = partsOf(listed).flatMap((part) => part.map((file) => file.path));

    expect(placed.sort()).toEqual(listed.map((file) => file.path).sort());
  });

  it('gives the same parts whatever the order of the files', () => {
    const paths = (parts: SpecFile[][]) => parts.map((part) => part.map((file) => file.path).sort());

    expect(paths(partsOf([...listed].reverse()))).toEqual(paths(partsOf(listed)));
  });

  it('places every file of a related subset, as --findRelatedTests gives it, in exactly one part', () => {
    const related = listed.filter((_, index) => index % 7 === 0);
    const placed = partsOf(related).flatMap((part) => part.map((file) => file.path));

    expect(placed.sort()).toEqual(related.map((file) => file.path).sort());
  });

  it('runs the files of a part longest first', () => {
    const times = new TimedSequencer()
      .sort(listed)
      .map((file) => specTimes[specKey(file.context.config.rootDir, file.path)]);

    expect(times).toEqual([...times].sort((a, b) => b - a));
  });

  it('places a spec file that the table does not list in exactly one part', () => {
    const unlisted = specOf('src/not-timed.spec.ts');

    expect(partsOf([...listed, unlisted]).filter((part) => part.includes(unlisted))).toHaveLength(1);
  });

  it('balances the parts by their times, so none is longer than another by more than the longest file', () => {
    const totals = partsOf(listed).map((part) =>
      part.reduce((sum, file) => sum + specTimes[specKey(file.context.config.rootDir, file.path)], 0),
    );
    const longest = Math.max(...Object.values(specTimes));

    expect(Math.max(...totals) - Math.min(...totals)).toBeLessThanOrEqual(longest);
  });
});
