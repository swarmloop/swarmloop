import { existsSync, readFileSync } from 'node:fs';
import { extname, join } from 'node:path';

const proseExtensions = new Set(['.md', '.markdown', '.mdx', '.txt', '.rst', '.adoc']);

const listMarker = /^\s*(?:[-*]|\d+\.)\s+/;

const sentenceBreak = /[.!?][*_)"'\]]*\s+[*_("[`]?[\p{Lu}\d]/u;

/** The text of a prose line as the sentence check reads it: no code spans, no link targets, no list marker. */
export function proseOf(line) {
  return line
    .replace(/`[^`]*`/g, '')
    .replace(/\]\([^)]*\)/g, ']')
    .replace(listMarker, '');
}

/** The sentences of a prose line, each trimmed: a list marker is dropped and a code span never ends a sentence. */
export function sentencesOf(line) {
  const text = line.replace(listMarker, '');
  const masked = text.replace(/`[^`]*`/g, (span) => 'x'.repeat(span.length));
  const sentences = [];
  let start = 0;
  for (const match of masked.matchAll(new RegExp(sentenceBreak.source, 'gu'))) {
    const end = match.index + 1 + /^[*_)"'\]]*/.exec(match[0].slice(1))[0].length;
    sentences.push(text.slice(start, end));
    start = end;
  }
  sentences.push(text.slice(start));
  return sentences.map((sentence) => sentence.trim()).filter(Boolean);
}

/** Whether a line of prose holds a sentence end followed by the start of another sentence. */
export function holdsTwoSentences(line) {
  return sentenceBreak.test(proseOf(line));
}

/** The 1-based numbers of the prose lines of a text that hold two sentences. */
export function sentenceLines(text) {
  const numbers = [];
  let fence = null;
  text.split('\n').forEach((line, index) => {
    const marker = /^\s*(```|~~~)/.exec(line)?.[1];
    if (fence) {
      fence = marker === fence ? null : fence;
      return;
    }
    if (marker) {
      fence = marker;
      return;
    }
    const first = line.trimStart()[0];
    if (first !== '|' && first !== '#' && holdsTwoSentences(line)) {
      numbers.push(index + 1);
    }
  });
  return numbers;
}

function docEntries(root) {
  const config = join(root, '.swarmloop.json');
  if (!existsSync(config)) {
    return [];
  }
  const { docs } = JSON.parse(readFileSync(config, 'utf8'));
  return Array.isArray(docs) ? docs : [];
}

function covers(entry, path) {
  const base = entry.replace(/\/+$/, '');
  return path === base || path.startsWith(`${base}/`);
}

/** Whether a file is a prose document by its extension: images and other files that are not prose are not read. */
function isProse(path) {
  return proseExtensions.has(extname(path).toLowerCase());
}

/**
 * Violations `<path>:<line>: two sentences on one line` in the prose documents the `docs` list of the repository names.
 */
export function docSentenceViolations(root, files) {
  const entries = docEntries(root);
  const violations = [];
  for (const rel of files) {
    if (!entries.some((entry) => covers(entry, rel)) || !isProse(rel) || !existsSync(join(root, rel))) {
      continue;
    }
    for (const number of sentenceLines(readFileSync(join(root, rel), 'utf8'))) {
      violations.push(`${rel}:${number}: two sentences on one line`);
    }
  }
  return violations;
}
