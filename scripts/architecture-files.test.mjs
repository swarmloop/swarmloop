import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const folder = join(root, 'architecture');
const core = join(root, 'ARCHITECTURE.md');

const read = (path) => readFileSync(path, 'utf8');
const processFiles = () => readdirSync(folder).filter((name) => name.endsWith('.md'));
const indexOf = () => {
  const text = read(core);
  const part3 = text.slice(text.indexOf('# Part 3.'), text.indexOf('# Part 4.'));
  return [...part3.matchAll(/\]\(architecture\/([^)]+\.md)\)/g)].map((match) => match[1]);
};

test('lists every process file in the index of Part 3 and every listed file exists', () => {
  const listed = indexOf();

  assert.equal(new Set(listed).size, listed.length);
  assert.deepEqual([...listed].sort(), processFiles().sort());
});

test('holds no Today line in the core, a process file or AGENTS.md', () => {
  const paths = [core, join(root, 'AGENTS.md'), ...processFiles().map((name) => join(folder, name))];
  const found = paths.flatMap((path) =>
    read(path)
      .split('\n')
      .filter((line) => /\bToday\b/.test(line))
      .map((line) => `${path}: ${line.slice(0, 80)}`),
  );

  assert.deepEqual(found, []);
});

test('resolves every relative markdown link of the core and of the process files', () => {
  const files = [core, ...processFiles().map((name) => join(folder, name))];
  const missing = files.flatMap((path) =>
    [...read(path).matchAll(/\]\(([^)#]+\.md)(?:#[^)]*)?\)/g)]
      .map((match) => match[1])
      .filter((target) => !/^https?:/.test(target))
      .filter((target) => !existsSync(resolve(dirname(path), target)))
      .map((target) => `${path}: ${target}`),
  );

  assert.deepEqual(missing, []);
});

test('leaves no section number such as 3.11 in a process file', () => {
  const found = processFiles().flatMap((name) =>
    read(join(folder, name))
      .split('\n')
      .filter((line) => /\b3\.\d{1,2}\b/.test(line))
      .map((line) => `${name}: ${line.slice(0, 80)}`),
  );

  assert.deepEqual(found, []);
});
