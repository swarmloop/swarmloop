// Jest loads this file as CommonJS, like jest.global-setup.js.
/* eslint-disable @typescript-eslint/no-require-imports */
// Splits each pass of the suite into its parts by the measured time of every spec file in spec-times.json, so the parts
// of a pass end together. It reads only that table and the list of files Jest gives it, so every part computes the
// same split.
const BaseSequencer = require('@jest/test-sequencer').default;
const specTimes = require('./spec-times.json');
const { specKey } = require('../scripts/spec-key.cjs');

/** The weight of a file missing from the table: the table's median, or 1 when the table is empty. */
function missingWeight(values) {
  if (values.length === 0) return 1;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function byKey(a, b) {
  if (a.key === b.key) return 0;
  return a.key < b.key ? -1 : 1;
}

class TimedSequencer extends BaseSequencer {
  /** Puts each file, longest first, into the part with the smallest total so far, and returns part `shardIndex`. */
  shard(tests, { shardIndex, shardCount }) {
    const missing = missingWeight(Object.values(specTimes));
    const weighted = tests.map((test) => {
      const key = specKey(test.context.config.rootDir, test.path);
      return { test, key, weight: specTimes[key] ?? missing };
    });
    weighted.sort((a, b) => b.weight - a.weight || byKey(a, b));
    const parts = Array.from({ length: shardCount }, () => []);
    const totals = new Array(shardCount).fill(0);
    for (const item of weighted) {
      const lightest = totals.indexOf(Math.min(...totals));
      totals[lightest] += item.weight;
      parts[lightest].push(item.test);
    }
    return parts[shardIndex - 1];
  }
}

module.exports = TimedSequencer;
