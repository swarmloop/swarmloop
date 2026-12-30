/** @type {import('jest').Config} */
module.exports = {
  moduleFileExtensions: ['js', 'json', 'ts'],
  rootDir: '.',
  testRegex: '(src|test)/.*\\.(spec|e2e\\.spec)\\.ts$',
  transform: {
    '^.+\\.ts$': ['ts-jest', { tsconfig: '<rootDir>/tsconfig.jest.json' }],
  },
  cacheDirectory: '<rootDir>/.jest-cache',
  testEnvironment: 'node',
  // Splits each --shard part by the measured time of each spec file in spec-times.json.
  testSequencer: '<rootDir>/jest.sequencer.js',
  globalSetup: '<rootDir>/jest.global-setup.js',
  globalTeardown: '<rootDir>/jest.global-teardown.js',
  setupFiles: ['<rootDir>/jest.setup.js'],
  setupFilesAfterEnv: ['<rootDir>/jest.test-start.js'],
  testTimeout: 20000,
  // Replace a worker between spec files once its heap passes this size.
  // One 71-file run pointed to a worker's heap growing with each flow spec file as the reason a grown worker ran the
  // same spec two to three times slower. A second pair of runs showed no stable gain from this limit, so that cause is
  // not confirmed.
  workerIdleMemoryLimit: '1500MB',
  reporters: ['default', '<rootDir>/../scripts/jest-slowest-files.mjs'],
};
