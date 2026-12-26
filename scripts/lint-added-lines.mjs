import { execFile, execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { ESLint } from 'eslint';
import { STRICT_CONFIG } from './lint-batch.mjs';

const run = promisify(execFile);
const LINT_BATCH = resolve(dirname(fileURLToPath(import.meta.url)), 'lint-batch.mjs');

/**
 * Most files of one TypeScript project linted in one process. Measured peak memory on files of server/src: 20 files
 * 1.1 GB, 100 files 1.3 GB, 200 files 1.4 GB, 457 files 1.9 GB, where one process for 457 files of both projects
 * ran out of heap. The cap keeps a process under 1.8 GB.
 */
export const BATCH_SIZE = 200;

const git = (root, args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 1 << 28 });

/** Maps each file to the [first, last] line ranges the diff against `base` adds or modifies. */
function addedRanges(root, base, files) {
  const ranges = new Map(files.map((file) => [file, []]));
  const diff = git(root, ['diff', '-U0', '--no-color', '--no-renames', base, '--', ...files]);
  let current = null;
  for (const line of diff.split('\n')) {
    if (line.startsWith('+++ ')) {
      current = ranges.get(line.slice(4).replace(/\t.*$/, '').replace(/^b\//, '')) ?? null;
      continue;
    }
    const hunk = /^@@ -\S+ \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (hunk && current) {
      const start = Number(hunk[1]);
      const count = hunk[2] === undefined ? 1 : Number(hunk[2]);
      if (count > 0) current.push([start, start + count - 1]);
    }
  }
  // A file git does not track yet has no diff: all of it is new.
  const untracked = git(root, ['ls-files', '--others', '--exclude-standard', '-z', '--', ...files]).split('\0');
  for (const file of untracked.filter(Boolean)) ranges.get(file)?.push([1, Infinity]);
  return ranges;
}

/** The folder, relative to `root`, of the nearest tsconfig.json above `file`; '' when there is none below `root`. */
function projectOf(root, file) {
  let folder = dirname(file);
  while (folder !== '.' && !existsSync(resolve(root, folder, 'tsconfig.json'))) folder = dirname(folder);
  return folder === '.' ? '' : folder;
}

/**
 * Splits `files` into the batches one process lints each: the files of one TypeScript project together, so a process
 * never builds the programs of two projects, cut into batches of at most BATCH_SIZE files. Projects come in the order
 * of their first file and the files of a project keep their order.
 */
export function lintBatches(root, files) {
  const projects = new Map();
  for (const file of files) {
    const project = projectOf(root, file);
    if (!projects.has(project)) projects.set(project, []);
    projects.get(project).push(file);
  }
  const batches = [];
  for (const group of projects.values()) {
    for (let start = 0; start < group.length; start += BATCH_SIZE) batches.push(group.slice(start, start + BATCH_SIZE));
  }
  return batches;
}

/** The results of linting `files` with the strict config, each batch of them in a process of its own. */
async function lintInBatches(root, files, fix) {
  const results = [];
  for (const batch of lintBatches(root, files)) {
    const args = [LINT_BATCH, root, ...(fix ? ['--fix'] : []), ...batch];
    const { stdout } = await run(process.execPath, args, { cwd: root, maxBuffer: 1 << 28 });
    results.push(...JSON.parse(stdout));
  }
  return results;
}

/**
 * Lints `files` with the strict config. An error in a changed file always fails; a warning fails only on a line
 * the change added or modified since `base`. Returns the kept results and the formatted report.
 */
export async function lintAddedLines({ root, base, files, fix = false }) {
  const results = await lintInBatches(root, files, fix);
  const ranges = addedRanges(root, base, files);
  const kept = [];
  for (const result of results) {
    const file = result.filePath.slice(root.length + 1);
    const added = ranges.get(file) ?? [];
    const messages = result.messages.filter(
      (message) => message.severity === 2 || added.some(([from, to]) => message.line >= from && message.line <= to),
    );
    if (messages.length) kept.push({ ...result, messages });
  }
  const eslint = new ESLint({ cwd: root, overrideConfigFile: resolve(root, STRICT_CONFIG) });
  const formatter = await eslint.loadFormatter('stylish');
  return { kept, report: await formatter.format(kept) };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const fix = args[0] === '--fix';
  const [base, ...files] = fix ? args.slice(1) : args;
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const { kept, report } = await lintAddedLines({ root, base, files, fix });
  if (report) process.stdout.write(report);
  process.exitCode = kept.length ? 1 : 0;
}
