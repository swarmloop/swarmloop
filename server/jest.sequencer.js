// Jest loads this file as CommonJS, like jest.global-setup.js.
/* eslint-disable @typescript-eslint/no-require-imports */
// Splits each pass of the suite into its parts by the measured time of every spec file in spec-times.json, so the parts
// of a pass end together. It reads only that table and the list of files Jest gives it, so every part computes the
// same split.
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

/** The files Jest gives, each with its weight, longest first and ties by key. */
function weighted(tests) {
  const missing = missingWeight(Object.values(specTimes));
  return tests
    .map((test) => {
      const key = specKey(test.context.config.rootDir, test.path);
      return { test, key, weight: specTimes[key] ?? missing };
    })
    .sort((a, b) => b.weight - a.weight || byKey(a, b));
}

/** The sequencer Jest calls for the server suite. It keeps no cache of its own. */
class TimedSequencer {
  /** Puts each file, longest first, into the part with the smallest total so far, and returns part `shardIndex`. */
  shard(tests, { shardIndex, shardCount }) {
    const parts = Array.from({ length: shardCount }, () => []);
    const totals = new Array(shardCount).fill(0);
    for (const item of weighted(tests)) {
      const lightest = totals.indexOf(Math.min(...totals));
      totals[lightest] += item.weight;
      parts[lightest].push(item.test);
    }
    return parts[shardIndex - 1];
  }

  /** Runs the files of a part longest first. */
  sort(tests) {
    return weighted(tests).map((item) => item.test);
  }

  /** Jest's `-o` reruns the failed files from its cache, which this sequencer does not keep, so every file runs. */
  allFailedTests(tests) {
    return tests;
  }

  /** The table is the only input, so there is nothing to record after a run. */
  cacheResults() {}
}

module.exports = TimedSequencer;
