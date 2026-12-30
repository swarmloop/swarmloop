import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { formatSlowestFiles, specSeconds } from './slowest-files.mjs';

// Jest reporter: prints the slowest test files at the end of a run, and with SPEC_TIMES_FILE writes every file's
// seconds as JSON. It never changes the exit code.
export default class JestSlowestFiles {
  constructor(globalConfig) {
    this.rootDir = globalConfig.rootDir;
  }

  onRunComplete(_contexts, results) {
    try {
      const files = results.testResults.map((result) => ({
        path: result.testFilePath,
        ms: result.perfStats.end - result.perfStats.start,
      }));
      const block = formatSlowestFiles(this.rootDir, files);
      if (block !== '') {
        process.stdout.write(`\n${block}`);
      }
      this.writeSpecTimes(files);
    } catch (error) {
      process.stderr.write(`slowest test files: not shown (${error.message})\n`);
    }
  }

  /** A relative SPEC_TIMES_FILE is resolved against the package folder. */
  writeSpecTimes(files) {
    const path = process.env.SPEC_TIMES_FILE;
    if (!path) {
      return;
    }
    try {
      writeFileSync(resolve(this.rootDir, path), `${JSON.stringify(specSeconds(this.rootDir, files), null, 2)}\n`);
    } catch (error) {
      process.stderr.write(`spec times: not written (${error.message})\n`);
    }
  }
}
