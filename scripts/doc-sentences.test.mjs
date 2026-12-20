import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { docSentenceViolations, sentenceLines } from './doc-sentences.mjs';

function makeRoot(files) {
  const root = mkdtempSync(join(tmpdir(), 'doc-sentences-'));
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  }
  return root;
}

const docsConfig = (docs) => JSON.stringify({ docs });

test('a paragraph line with two sentences fails', () => {
  assert.deepEqual(sentenceLines('One sentence.\nFirst one. Second one.\n'), [2]);
});

test('one sentence per line passes', () => {
  assert.deepEqual(sentenceLines('First one.\nSecond one, with a comma.\nA question?\n'), []);
});

test('two sentences inside one code span pass', () => {
  assert.deepEqual(sentenceLines('Run `a. B. c` now.\n'), []);
});

test('a fenced block, a table row and a heading are skipped', () => {
  const text = [
    '```',
    'One. Two.',
    '```',
    '~~~',
    'One. Two.',
    '~~~',
    '| One. Two. | x |',
    '# Part 1. The core',
    '',
  ].join('\n');
  assert.deepEqual(sentenceLines(text), []);
});

test('a numbered list item with one sentence passes', () => {
  assert.deepEqual(sentenceLines('1. One item.\n- Another item.\n'), []);
});

test('a bold label followed by a sentence fails', () => {
  assert.deepEqual(sentenceLines('**Label.** The sentence.\n'), [1]);
});

test('a link target is not read, a sentence after a link text is', () => {
  assert.deepEqual(sentenceLines('See [a page](docs/x.md#a. B).\n'), []);
  assert.deepEqual(sentenceLines('See [a page](docs/x.md). Then go.\n'), [1]);
});

test('a docs entry covers the exact file or the files under a folder', () => {
  const root = makeRoot({
    '.swarmloop.json': docsConfig(['docs/', 'README.md']),
    'docs/a.md': 'One. Two.\n',
    'README.md': 'Fine.\nOne. Two.\n',
  });

  assert.deepEqual(docSentenceViolations(root, ['docs/a.md', 'README.md']), [
    'docs/a.md:1: two sentences on one line',
    'README.md:2: two sentences on one line',
  ]);
});

test('a file outside the docs list is not read', () => {
  const root = makeRoot({
    '.swarmloop.json': docsConfig(['docs/']),
    'notes/a.md': 'One. Two.\n',
    'docs-x/a.md': 'One. Two.\n',
  });

  assert.deepEqual(docSentenceViolations(root, ['notes/a.md', 'docs-x/a.md']), []);
});

test('no .swarmloop.json or no docs list gives nothing', () => {
  assert.deepEqual(docSentenceViolations(makeRoot({ 'a.md': 'One. Two.\n' }), ['a.md']), []);
  assert.deepEqual(docSentenceViolations(makeRoot({ '.swarmloop.json': '{}', 'a.md': 'One. Two.\n' }), ['a.md']), []);
});

test('an image under a docs entry is not read as prose', () => {
  const root = makeRoot({
    '.swarmloop.json': docsConfig(['docs/']),
    'docs/images/x.svg': '<svg><text>One. Two.</text></svg>\n',
  });

  assert.deepEqual(docSentenceViolations(root, ['docs/images/x.svg']), []);
});

test('a markdown line with two sentences under a docs entry still fails beside an image', () => {
  const root = makeRoot({
    '.swarmloop.json': docsConfig(['docs/']),
    'docs/images/x.svg': '<svg><text>One. Two.</text></svg>\n',
    'docs/a.md': 'One. Two.\n',
  });

  assert.deepEqual(docSentenceViolations(root, ['docs/images/x.svg', 'docs/a.md']), [
    'docs/a.md:1: two sentences on one line',
  ]);
});
