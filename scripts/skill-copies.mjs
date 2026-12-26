import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sentencesOf } from './doc-sentences.mjs';

/** A sentence shorter than this is a phrase, not a rule, and is never compared. */
const MIN_LENGTH = 25;

/** How many leading words of a sentence key the search of the server's code. */
const KEY_WORDS = 3;

/** The server's code that is not prompt code: tests and their helpers, the result definitions, frozen migrations. */
const NOT_PROMPT_CODE = [
  /\.spec\.ts$/,
  /\.spec-helpers\.ts$/,
  /^server\/src\/(?:testing|agent-result|history\/migrations)\//,
];

/** What is compared of a sentence: whitespace collapsed and case ignored. */
function normalized(text) {
  return text.replace(/\s+/g, ' ').trim().toLowerCase();
}

/** The lines of a skill file that hold sentences: no heading, no marker line, no plan-tool prefix. */
function proseLines(text) {
  return text.split('\n').flatMap((line, index) => {
    const trimmed = line.trim();
    if (trimmed.startsWith('#') || /^\[[^\]]*\]$/.test(trimmed)) {
      return [];
    }
    return [{ number: index + 1, text: trimmed.replace(/^\[(?:no )?plan tool\]\s+/, '') }];
  });
}

/** Every sentence of the skill files, in file order: its normalized text and where it stands. */
function skillSentences(root, files) {
  const sentences = [];
  for (const rel of files) {
    if (!/^skills\/.*\.md$/.test(rel) || !existsSync(join(root, rel))) {
      continue;
    }
    for (const { number, text } of proseLines(readFileSync(join(root, rel), 'utf8'))) {
      for (const sentence of sentencesOf(text).map(normalized)) {
        if (sentence.length >= MIN_LENGTH) {
          sentences.push({ text: sentence, file: rel, line: number });
        }
      }
    }
  }
  return sentences;
}

/** The words of a normalized text with the offset each starts at. */
function wordsOf(text) {
  return [...text.matchAll(/[\p{L}\p{N}_]+/gu)].map((match) => ({ word: match[0], at: match.index }));
}

function keyOf(words, from) {
  return words
    .slice(from, from + KEY_WORDS)
    .map((item) => item.word)
    .join(' ');
}

/** The sentences by their first words, with the offset of the first word inside the sentence. */
function sentenceIndex(sentences) {
  const index = new Map();
  for (const sentence of sentences) {
    const words = wordsOf(sentence.text);
    if (words.length < KEY_WORDS) {
      continue;
    }
    const key = keyOf(words, 0);
    index.set(key, [...(index.get(key) ?? []), { ...sentence, lead: words[0].at }]);
  }
  return index;
}

/** Violations `<skill>:<line>: also in <skill>:<line>` for a sentence that two skill files hold. */
function twoSkillViolations(sentences) {
  const first = new Map();
  const violations = [];
  for (const sentence of sentences) {
    const held = first.get(sentence.text);
    if (!held) {
      first.set(sentence.text, sentence);
    } else if (held.file !== sentence.file) {
      violations.push(`${sentence.file}:${sentence.line}: also in ${held.file}:${held.line}`);
    }
  }
  return violations;
}

/** The text of a code line as a prompt reads it: whitespace collapsed, case ignored, quote escapes undone. */
function codeLine(line) {
  return normalized(line.replace(/\\(['"])/g, '$1'));
}

/** Violations `<file>:<line>: copies <skill>:<line>` for the lines of one code file that hold a skill sentence. */
function codeViolations(rel, text, index) {
  const violations = [];
  text.split('\n').forEach((raw, number) => {
    const line = codeLine(raw);
    const words = wordsOf(line);
    for (let at = 0; at < words.length; at++) {
      for (const sentence of index.get(keyOf(words, at)) ?? []) {
        if (line.startsWith(sentence.text, words[at].at - sentence.lead)) {
          violations.push(`${rel}:${number + 1}: copies ${sentence.file}:${sentence.line}`);
        }
      }
    }
  });
  return violations;
}

/**
 * Violations of the one-copy rule for the rules of agents: a sentence (25 or more characters, whitespace and case
 * ignored) that two skill files hold, or that a line of the server's prompt code holds. A shared file that several
 * skills include is one file, so it is one copy.
 */
export function skillCopyViolations(root, files) {
  const sentences = skillSentences(root, files);
  const violations = twoSkillViolations(sentences);
  const index = sentenceIndex(sentences);
  for (const rel of files) {
    const isCode = rel.startsWith('server/src/') && rel.endsWith('.ts');
    if (!isCode || NOT_PROMPT_CODE.some((pattern) => pattern.test(rel)) || !existsSync(join(root, rel))) {
      continue;
    }
    violations.push(...codeViolations(rel, readFileSync(join(root, rel), 'utf8'), index));
  }
  return violations;
}
