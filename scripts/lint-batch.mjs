import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';

/** The strict config, relative to the repository root. */
export const STRICT_CONFIG = 'eslint/eslint.strict.config.mjs';

/**
 * Lints one batch of files with the strict config in this process, writes the fixes when asked, and prints the results
 * as JSON. The type-aware parser keeps what it loads for as long as the process lives, so lint-added-lines.mjs gives
 * each batch a process of its own: the memory of the whole run follows the batch, not the diff.
 * Usage: node scripts/lint-batch.mjs <root> [--fix] <file>...
 */
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [root, ...rest] = process.argv.slice(2);
  const fix = rest[0] === '--fix';
  const eslint = new ESLint({ cwd: root, overrideConfigFile: resolve(root, STRICT_CONFIG), fix });
  const results = await eslint.lintFiles(fix ? rest.slice(1) : rest);
  if (fix) await ESLint.outputFixes(results);
  process.stdout.write(JSON.stringify(results));
}
