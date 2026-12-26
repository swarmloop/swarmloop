import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { sentencesOf } from './doc-sentences.mjs';
import { skillCopyViolations } from './skill-copies.mjs';

const RULE = 'Never restate a rule of a skill in the code of a prompt.';

function violationsOf(files) {
  const root = mkdtempSync(join(tmpdir(), 'skill-copies-'));
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  }
  return skillCopyViolations(root, Object.keys(files));
}

test('a skill sentence in the server prompt code fails, whatever its quotes and case', () => {
  assert.deepEqual(
    violationsOf({
      'skills/plan/SKILL.md': `# Plan\n\nFirst sentence of the plan. ${RULE}\n`,
      'server/src/steps/plan/plan.prompts.ts': `export const A = [\n  'Say it. never restate a rule  of a skill in the code of a prompt.',\n];\n`,
    }),
    ['server/src/steps/plan/plan.prompts.ts:2: copies skills/plan/SKILL.md:3'],
  );
});

test('a sentence inside a longer string and one with an escaped quote are found', () => {
  assert.deepEqual(
    violationsOf({
      'skills/plan/SKILL.md': "Keep the person's words as they wrote them in the reply.\n",
      'server/src/a.ts': "const x = 'Do it, and keep the person\\'s words as they wrote them in the reply.';\n",
    }),
    ['server/src/a.ts:1: copies skills/plan/SKILL.md:1'],
  );
});

test('the same sentence in two skill files fails, differing only in case or whitespace', () => {
  assert.deepEqual(
    violationsOf({
      'skills/a/SKILL.md': `${RULE}\n`,
      'skills/b/SKILL.md': `Other text here. ${RULE.toUpperCase().replace(' A ', '   A ')}\n`,
    }),
    ['skills/b/SKILL.md:1: also in skills/a/SKILL.md:1'],
  );
});

test('the same sentence in a skill and a shared file, or in two shared files, fails', () => {
  assert.deepEqual(
    violationsOf({
      'skills/a/SKILL.md': `${RULE}\n`,
      'skills/a/shared.md': `- ${RULE}\n`,
      'skills/b/shared.md': `${RULE}\n`,
    }),
    ['skills/a/shared.md:1: also in skills/a/SKILL.md:1', 'skills/b/shared.md:1: also in skills/a/SKILL.md:1'],
  );
});

test('a sentence in one shared file that two skills include is one copy', () => {
  assert.deepEqual(
    violationsOf({
      'skills/a/SKILL.md': '# A\n\n[shared: plan/shared.md]\n',
      'skills/b/SKILL.md': '# B\n\n[shared: plan/shared.md]\n',
      'skills/plan/shared.md': `${RULE}\n`,
    }),
    [],
  );
});

test('spec files, spec helpers, testing, agent results and migrations are not prompt code', () => {
  const code = `const rule = '${RULE}';\n`;
  assert.deepEqual(
    violationsOf({
      'skills/a/SKILL.md': `${RULE}\n`,
      'server/src/steps/a.spec.ts': code,
      'server/src/steps/a.spec-helpers.ts': code,
      'server/src/testing/golden/a.json': code,
      'server/src/testing/fake.ts': code,
      'server/src/agent-result/definitions/a.ts': code,
      'server/src/history/migrations/postgres/1-a.ts': code,
      'dashboard/lib/a.ts': code,
    }),
    [],
  );
});

test('headings, marker lines and sentences under 25 characters are not counted', () => {
  assert.deepEqual(
    violationsOf({
      'skills/a/SKILL.md':
        '# Never restate a rule of a skill\n[Never restate a rule of a skill]\nDo not run git. Short.\n',
      'skills/b/SKILL.md':
        '# Never restate a rule of a skill\n[Never restate a rule of a skill]\nDo not run git. Short.\n',
      'server/src/a.ts': "const x = 'Never restate a rule of a skill. Do not run git. Short.';\n",
    }),
    [],
  );
});

test('a plan-tool prefix and a list marker are not part of the sentence', () => {
  assert.deepEqual(
    violationsOf({
      'skills/a/SKILL.md': `[plan tool] ${RULE}\n`,
      'skills/b/SKILL.md': `- ${RULE}\n`,
    }),
    ['skills/b/SKILL.md:1: also in skills/a/SKILL.md:1'],
  );
});

test('a sentence repeated inside one skill file is not a copy', () => {
  assert.deepEqual(violationsOf({ 'skills/a/SKILL.md': `${RULE}\n${RULE}\n` }), []);
});

test('a sentence end inside a code span does not split the sentence', () => {
  assert.deepEqual(sentencesOf('Run `a. B` now. Then stop.'), ['Run `a. B` now.', 'Then stop.']);
  assert.deepEqual(sentencesOf('- One item here.'), ['One item here.']);
});
