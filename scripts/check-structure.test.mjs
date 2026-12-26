import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { findViolations } from './check-structure.mjs';

// Built from parts so that this file does not match its own rules.
const oldPrefix = ['--prefix', 'nest'].join(' ');
const oldImage = ['swarmloop', 'nest'].join('-');
const folder = ['node', 'modules'].join('_');
const oldNested = ['swarmloop', 'nested'].join('-');

const realRules = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'structure-rules.json'), 'utf8'),
);
// The path rules run on small made-up trees; the folder and root rules have their own tests and wiring tests below.
const { folders, root: rootRule, ...rules } = realRules;

function makeRoot(files) {
  const root = mkdtempSync(join(tmpdir(), 'structure-'));
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  }
  return root;
}

test('reports a forbidden folder that is present', () => {
  const root = makeRoot({});
  mkdirSync(join(root, 'nest'));

  const violations = findViolations({ root, rules, files: [] });

  assert.equal(violations.length, 1);
  assert.match(violations[0], /^nest: must not exist/);
});

test('reports a --prefix match on an old package name', () => {
  const files = { 'package.json': `{ "build": "npm run build ${oldPrefix}" }\n` };
  const root = makeRoot(files);

  const violations = findViolations({ root, rules, files: ['package.json'] });

  assert.equal(violations.length, 1);
  assert.match(violations[0], /^package\.json:1:/);
});

test('reports an old image name match', () => {
  const files = { 'docker-compose.yml': `services:\n  server:\n    image: ${oldImage}\n` };
  const root = makeRoot(files);

  const violations = findViolations({ root, rules, files: ['docker-compose.yml'] });

  assert.equal(violations.length, 1);
  assert.match(violations[0], /^docker-compose\.yml:3:/);
});

test('does not match a temp directory name that only starts with the old name', () => {
  const files = { 'server/src/worktree.spec.ts': `const dir = '${oldNested}-';\n` };
  const root = makeRoot(files);

  const violations = findViolations({ root, rules, files: ['server/src/worktree.spec.ts'] });

  assert.deepEqual(violations, []);
});

test('skips files under docs/refactor', () => {
  const files = { 'docs/refactor/21.md': `run ${oldPrefix}\n` };
  const root = makeRoot(files);

  const violations = findViolations({ root, rules, files: ['docs/refactor/21.md'] });

  assert.deepEqual(violations, []);
});

test('forbidInFile reports the old sentence in that file only and not in another file', () => {
  const { file, pattern } = rules.forbidInFile[0];
  const sentence = `${pattern}.\n`;
  const root = makeRoot({ [file]: sentence, 'docs/other.md': sentence });

  const violations = findViolations({ root, rules, files: [file, 'docs/other.md'] });

  assert.equal(violations.length, 1);
  assert.match(violations[0], new RegExp(`^${file}:1:`));
});

test('a forbidInFile entry that names a folder reads every listed file under it', () => {
  const folderRules = { ...rules, forbidInFile: [{ file: 'server/src', pattern: 'old sentence' }] };
  const root = makeRoot({
    'server/src/a.ts': '// the old sentence\n',
    'server/src/deep/b.ts': 'fine\nthe old sentence again\n',
    'server/src/unlisted.ts': 'the old sentence\n',
    'skills/c.md': 'the old sentence\n',
  });

  const violations = findViolations({
    root,
    rules: folderRules,
    files: ['server/src/a.ts', 'server/src/deep/b.ts', 'skills/c.md', 'server/src/gone.ts'],
  });

  assert.deepEqual(violations, [
    'server/src/a.ts:1: // the old sentence',
    'server/src/deep/b.ts:2: the old sentence again',
  ]);
});

test('the removed rule sentences are also banned in server/src', () => {
  const banned = rules.forbidInFile.filter(({ file }) => file === 'server/src').map(({ pattern }) => pattern);

  assert.deepEqual(banned, [
    ['A behavior it removes is', 'not a missing requirement'].join(' '),
    ['is required and is', 'never returned'].join(' '),
    ['A pipeline return changes the code', 'or the failed test'].join(' '),
    ['The limit is a safety limit', 'against a runaway plan'].join(' '),
    ['Check the checklist in this message', 'for correctness'].join(' '),
  ]);
});

test('compose.yml pulls its images: no build and no source path (compose.build.yml builds)', () => {
  const composeRules = {
    ...rules,
    forbidInFile: rules.forbidInFile.filter(({ file }) => file === 'compose.yml'),
  };
  const check = (text) => findViolations({ root: makeRoot({ 'compose.yml': text }), rules: composeRules, files: [] });

  assert.equal(check('services:\n  server:\n    build:\n      context: .\n').length > 0, true);
  assert.equal(check('services:\n  server:\n    volumes:\n      - ./server:/app\n').length, 1);
  assert.deepEqual(
    check(
      'services:\n  server:\n    image: ghcr.io/swarmloop/swarmloop-server:1\n    volumes:\n      - ${HOME_DIR}/data:/app/data\n',
    ),
    [],
  );
});

test('no compose file mounts data/ into the dashboard', () => {
  const composeRules = {
    ...rules,
    forbidInFile: rules.forbidInFile.filter(({ file }) => file.startsWith('compose')),
  };
  const check = (text) => findViolations({ root: makeRoot({ 'compose.yml': text }), rules: composeRules, files: [] });

  assert.equal(
    check(
      'services:\n  dashboard:\n    image: x\n    volumes:\n      - ${HOME}/data:/app/dashboard/public/run-logs:ro\n',
    ).length,
    1,
  );
  assert.deepEqual(check('services:\n  dashboard:\n    image: x\n'), []);
});

test('compose.yml permits the stack folder mount and the parent checkouts interpolation', () => {
  const composeRules = {
    ...rules,
    forbidInFile: rules.forbidInFile.filter(({ file }) => file === 'compose.yml'),
  };
  const check = (text) => findViolations({ root: makeRoot({ 'compose.yml': text }), rules: composeRules, files: [] });
  const stack =
    'services:\n  server:\n    image: x\n    environment:\n      - SWARMLOOP_ENV_FILE=/app/stack/.env\n    volumes:\n      - .:/app/stack:ro\n      - ${CHECKOUTS_ROOT:-..}:/checkouts\n';

  assert.deepEqual(check(stack), []);
  assert.equal(check(`${stack}      - ./server:/app\n`).length, 1);
  assert.equal(check(`${stack}      - ../repo:/x\n`).length, 1);
});

test('compose.override.yml may not mount data/ into the dashboard', () => {
  const composeRules = {
    ...rules,
    forbidInFile: rules.forbidInFile.filter(({ file }) => file.startsWith('compose')),
  };
  const check = (text) =>
    findViolations({ root: makeRoot({ 'compose.override.yml': text }), rules: composeRules, files: [] });

  assert.equal(
    check('services:\n  dashboard:\n    volumes:\n      - ./data:/app/dashboard/public/run-logs:ro\n').length,
    1,
  );
  assert.deepEqual(check('services:\n  dashboard:\n    build:\n      context: .\n'), []);
});

test('release.yml reacts to tags only', () => {
  const workflowRules = {
    ...rules,
    forbidInFile: rules.forbidInFile.filter(({ file }) => file === '.github/workflows/release.yml'),
  };
  const check = (text) =>
    findViolations({ root: makeRoot({ '.github/workflows/release.yml': text }), rules: workflowRules, files: [] });

  assert.deepEqual(check("on:\n  push:\n    tags: ['v*']\n"), []);
  assert.equal(check('on:\n  push:\n    branches: [main]\n').length, 1);
  assert.equal(check('on:\n  pull_request:\n').length, 1);
  assert.equal(check("on:\n  schedule:\n    - cron: '0 0 * * *'\n").length, 1);
});

test('forbidOutside reports an image name outside the resolver and lets the resolver and its spec keep it', () => {
  const name = ['swarmloop', 'agent', 'base'].join('-');
  const files = {
    'server/src/sandbox/foo.ts': `const image = '${name}';\n`,
    'server/src/sandbox/images/image-resolver.ts': `const image = '${name}';\n`,
    'server/src/sandbox/images/image-resolver.spec.ts': `const image = '${name}';\n`,
    'server/src/agent/foo.spec.ts': `mkdtemp(join(tmpdir(), '${name}-'));\n`,
    'docker-compose.yml': `image: ${name}\n`,
  };
  const root = makeRoot(files);

  const violations = findViolations({ root, rules, files: Object.keys(files) });

  assert.equal(violations.length, 1);
  assert.match(violations[0], /^server\/src\/sandbox\/foo\.ts:1:/);
});

test('forbidOutside reports a step, an environment or an agent file that reads RUNTIME or a model env itself, and lets a string in a spec helper be', () => {
  const files = {
    'server/src/steps/plan/plan.step.ts': 'const model = env.MODEL_PLAN;\n',
    'server/src/steps/shared/launch.ts': 'const runtime = this.config.env.RUNTIME;\n',
    'server/src/steps/plan/plan.spec-helpers.ts': "const lines = ['RUNTIME=cursor', 'MODEL_PLAN=m'];\n",
    'server/src/environment/project/environments.ts': 'const runtime = this.config.env.RUNTIME;\n',
    'server/src/agent/spend.ts': 'const model = env.MODEL_PLAN;\n',
    'server/src/config/agents/agents.ts': 'const model = env.MODEL_PLAN;\n',
  };
  const root = makeRoot(files);

  const violations = findViolations({ root, rules, files: Object.keys(files) });

  assert.equal(violations.length, 4);
  assert.match(violations[0], /^server\/src\/steps\/plan\/plan\.step\.ts:1:/);
  assert.match(violations[1], /^server\/src\/steps\/shared\/launch\.ts:1:/);
  assert.match(violations[2], /^server\/src\/environment\/project\/environments\.ts:1:/);
  assert.match(violations[3], /^server\/src\/agent\/spend\.ts:1:/);
});

test('forbidOutside reports a block code or an error document read in the three state readers and lets the display read and other files be', () => {
  const files = {
    'server/src/history/run-state.ts':
      'const code = blockCode(step, error);\nconst stored = readReason(run.stateReason);\n',
    'server/src/pipeline/commands/command.service.ts':
      "const documents = await latestDocuments([run.id], [...KINDS, 'error']);\n",
    'server/src/api/run-view/flow/waiting.ts': "const residual = latest(current, 'error') ?? null;\n",
    'server/src/steps/step-error-end.ts': 'const code = blockCode(step, error);\n',
  };
  const root = makeRoot(files);

  const violations = findViolations({ root, rules, files: Object.keys(files) });

  assert.equal(violations.length, 2);
  assert.match(violations[0], /^server\/src\/history\/run-state\.ts:1:/);
  assert.match(violations[1], /^server\/src\/pipeline\/commands\/command\.service\.ts:1:/);
});

test('forbidOutside keeps the old phase name in the migration and nowhere else', () => {
  const old = ['brain', 'storm'].join('');
  const files = {
    'server/src/history/migrations/1795000000000-checks-step.ts': `name === '${old}'\n`,
    'server/src/history/migrations/checks-step.spec.ts': `['${old}']\n`,
    'server/src/contract/steps/steps.ts': `${old}: ['prepare'],\n`,
    'dashboard/features/run/phases.ts': `${old}: 'planning',\n`,
  };
  const root = makeRoot(files);

  const violations = findViolations({ root, rules, files: Object.keys(files) });

  assert.equal(violations.length, 2);
  assert.match(violations[0], /^server\/src\/contract\/steps\/steps\.ts:1:/);
  assert.match(violations[1], /^dashboard\/features\/run\/phases\.ts:1:/);
});

test('forbidOutside reports the block size outside free-bytes.ts and lets that file keep it', () => {
  const line = `const bytes = stats.bavail * stats.${['b', 'size'].join('')};\n`;
  const files = { 'server/src/x.ts': line, 'server/src/core/files/free-bytes.ts': line };
  const root = makeRoot(files);

  const violations = findViolations({ root, rules, files: Object.keys(files) });

  assert.equal(violations.length, 1);
  assert.match(violations[0], /^server\/src\/x\.ts:1:/);
});

test('forbidOutside reports an ecosystem folder in product code and lets a spec and event.target be', () => {
  const files = {
    'server/src/x.ts': `const skip = '${folder}';\n`,
    'server/src/x.spec.ts': `const skip = '${folder}';\n`,
    'dashboard/src/y.tsx': 'const node = event.target;\n',
  };
  const root = makeRoot(files);

  const violations = findViolations({ root, rules, files: Object.keys(files) });

  assert.equal(violations.length, 1);
  assert.match(violations[0], /^server\/src\/x\.ts:1:/);
});

test('reports a path in AGENTS.md that does not exist and is not ignored', () => {
  const root = makeRoot({ 'AGENTS.md': 'Rules.\nSee `src/gone/` and `gone.md`.\n' });

  const violations = findViolations({ root, rules, files: [], isIgnored: () => false });

  assert.deepEqual(violations, ['AGENTS.md:2: src/gone/', 'AGENTS.md:2: gone.md']);
});

test('accepts an existing path, an ignored path, a glob and a plain word in AGENTS.md', () => {
  const root = makeRoot({
    'AGENTS.md': 'Use `src/there.ts`, `local/`, `*.spec-helpers.ts`, `if (a/b)` and `Clock`.\n',
    'src/there.ts': '',
  });

  const violations = findViolations({ root, rules, files: [], isIgnored: (path) => path === 'local/' });

  assert.deepEqual(violations, []);
});

test('asks git whether a missing path in AGENTS.md is ignored', () => {
  const root = makeRoot({ 'AGENTS.md': 'Keep `.gitignore` and `local/` out.\n', '.gitignore': 'local/\n' });
  execFileSync('git', ['init', '-q'], { cwd: root });

  assert.deepEqual(findViolations({ root, rules, files: [] }), []);
});

test('forbidOutside reports a host name in the login page and lets the host map keep it', () => {
  const line = `const host = '${['Git', 'Hub'].join('')}';\n`;
  const files = { 'dashboard/app/login/page.tsx': line, 'dashboard/app/login/hosts.tsx': line };
  const root = makeRoot(files);

  const violations = findViolations({ root, rules, files: Object.keys(files) });

  assert.equal(violations.length, 1);
  assert.match(violations[0], /^dashboard\/app\/login\/page\.tsx:1:/);
});

test('forbidOutside reports a host name in the server outside the places that may keep it', () => {
  const line = `const host = '${['git', 'lab'].join('')}';\n`;
  const allowed = [
    'server/src/integrations/code-host/github/index.ts',
    'server/src/config/env/env.schema.ts',
    'server/src/history/migrations/1-x.ts',
    'server/src/testing/x.ts',
    'server/src/steps/x/x.spec.ts',
    'server/src/steps/x/x.spec-helpers.ts',
  ];

  const violations = check({ 'server/src/steps/x/x.step.ts': line });

  assert.equal(violations.length, 1);
  assert.match(violations[0], /^server\/src\/steps\/x\/x\.step\.ts:1:/);
  for (const file of allowed) {
    assert.deepEqual(check({ [file]: line }), [], file);
  }
  assert.equal(check({ 'server/src/steps/x/x.step.ts': `// ${['BIT', 'BUCKET'].join('')}\n` }).length, 1);
  assert.equal(check({ 'server/src/integrations/code-host/calls/x.ts': line }).length, 1);
});

test('forbidOutside reports a runtime or tracker name in the server outside integrations/', () => {
  const names = [
    ['Cl', 'aude'],
    ['Anth', 'ropic'],
    ['Co', 'dex'],
    ['Ji', 'ra'],
    ['Atlas', 'sian'],
    ['Conflu', 'ence'],
  ].map((parts) => parts.join(''));
  const forms = names.flatMap((name) => [name, name.toLowerCase(), name.toUpperCase()]);
  const cursor = ['Cur', 'sor'].join('');
  const cursorLines = [
    `new ${cursor}(`,
    cursor.toUpperCase(),
    `'${cursor.toLowerCase()}'`,
    `'.${cursor.toLowerCase()}'`,
  ];
  for (const line of [...forms.map((form) => `const x = '${form}';`), ...cursorLines]) {
    const violations = check({ 'server/src/steps/x/x.step.ts': `${line}\n` });

    assert.equal(violations.length, 1, line);
    assert.match(violations[0], /^server\/src\/steps\/x\/x\.step\.ts:1:/);
  }
  const line = `const x = '${names[0]}';\n`;
  const allowed = [
    'server/src/integrations/issue-tracker/x.ts',
    'server/src/integrations/agent-runtime/x/x.ts',
    'server/src/config/env/env.schema.ts',
    'server/src/history/migrations/1-x.ts',
    'server/src/testing/x.ts',
    'server/src/steps/x/x.spec.ts',
    'server/src/steps/x/x.spec-helpers.ts',
    'server/src/steps/plan/fixtures/x.md',
    'server/src/api/stats/x.expected.json',
  ];
  for (const file of allowed) {
    assert.deepEqual(check({ [file]: line }), [], file);
  }
  const page = `const a: Page${cursor} = events${cursor}; const ${cursor.toLowerCase()} = page.next;\n`;
  assert.deepEqual(check({ 'server/src/steps/x/x.step.ts': page }), []);
});

function check(files) {
  return findViolations({ root: makeRoot(files), rules, files: Object.keys(files) });
}

test('agent answer rules report a section( call on an answer in steps/', () => {
  const violations = check({ 'server/src/steps/x/x.step.ts': "const body = section(answer, 'plan');\n" });

  assert.equal(violations.length, 1);
  assert.match(violations[0], /^server\/src\/steps\/x\/x\.step\.ts:1:/);
});

test('agent answer rules report each prose read in its directory', () => {
  const cases = {
    'server/src/steps/x/a.ts': 'const text = run.agentResult.responseText;\n',
    'server/src/pipeline/b.ts': "const raw = stepOutput(root, key, 'plan', attempt);\n",
    'server/src/api/c.ts': 'const list = items(body);\n',
    'server/src/api/d.ts': "const cells = line.split('|');\n",
    'server/src/steps/x/e.ts': 'const label = /^questions:/m.exec(body);\n',
    'server/src/steps/x/f.ts': "const text = 'End with these sections: plan, summary.';\n",
    'server/src/steps/x/g.ts': "const text = 'Finish with a line decision: ok or return.';\n",
  };

  for (const [file, text] of Object.entries(cases)) {
    const violations = check({ [file]: text });
    assert.equal(violations.length, 1, file);
    assert.match(violations[0], new RegExp(`^${file.replaceAll('.', '\\.')}:1:`));
  }
});

test('agent answer rules report a label regex whatever the variable is called', () => {
  const cases = {
    'server/src/steps/commit/delivered.ts': 'const MET = /^\\W*(?:\\d+\\.\\s*)?met:\\s*.*\\(([^()]+)\\)\\s*$/gim;\n',
    'server/src/steps/x/decision.ts': 'const result = /^decision:\\s*(ok|return)/m.exec(answer);\n',
    'server/src/pipeline/job.ts': 'const job = /^job:\\s*(.+)$/m.exec(body)?.[1];\n',
  };

  for (const [file, text] of Object.entries(cases)) {
    const violations = check({ [file]: text });
    assert.equal(violations.length, 1, file);
    assert.match(violations[0], new RegExp(`^${file.replaceAll('.', '\\.')}:1:`));
  }
});

test('agent answer rules let the registry read the labels of its own pipeline_log document', () => {
  const text =
    "const result = /^result:\\s*(\\S+)/m.exec(body)?.[1] ?? '';\nconst job = /^job:\\s*(.+)$/m.exec(body)?.[1];\n";

  assert.deepEqual(check({ 'server/src/steps/contract/artifact-summaries.ts': text }), []);
  assert.equal(check({ 'server/src/steps/contract/artifact-summary.ts': text }).length, 2);
});

test('agent answer rules let the allowed files keep the same lines', () => {
  const cases = {
    'server/src/steps/shared/agent-start/agent-launcher.ts': 'const text = result.responseText;\n',
    'server/src/steps/shared/prompts/model-visit.ts': 'const text = agent.responseText;\n',
    'server/src/steps/shared/questions/answers.ts':
      'const label = /^answer:/m.exec(body);\nconst list = items(body);\n',
  };

  for (const [file, text] of Object.entries(cases)) {
    assert.deepEqual(check({ [file]: text }), [], file);
  }
});

test('agent answer rules skip spec files and files outside the three directories', () => {
  assert.deepEqual(
    check({
      'server/src/steps/x/x.step.spec.ts': "const body = section(answer, 'plan');\n",
      'server/src/steps/x/x.spec-helpers.ts': 'const text = run.responseText;\n',
      'server/src/agent-result/read.ts': "const raw = stepOutput(root, key, 'plan', attempt);\n",
      'server/src/contract/readable-log/readable-log.ts': 'const list = items(body);\n',
    }),
    [],
  );
});

test('agent answer rules do not match helper names or an object key that only look alike', () => {
  assert.deepEqual(
    check({
      'server/src/steps/x/x.step.ts':
        "const view = withSections(items.map(sectionOf));\nconst record = { decision: 'ok' };\nconst text = 'decision: ok when it is fixed.';\n",
    }),
    [],
  );
});

test('a forbidOutside include may be a list of prefixes', () => {
  const listRules = { ...rules, forbidOutside: [{ include: ['a/', 'b/'], pattern: 'bad' }] };
  const files = { 'a/x.ts': 'bad\n', 'b/y.ts': 'bad\n', 'c/z.ts': 'bad\n' };
  const root = makeRoot(files);

  const violations = findViolations({ root, rules: listRules, files: Object.keys(files) });

  assert.deepEqual(violations, ['a/x.ts:1: bad', 'b/y.ts:1: bad']);
});

test('the dashboard rule reports a decision read out of a log and lets a stored decision field be read', () => {
  const violations = check({
    'dashboard/features/run/live-chip.ts': 'const decision = /^decision: (ok|return)/m.exec(log);\n',
  });
  assert.equal(violations.length, 1);
  assert.match(violations[0], /^dashboard\/features\/run\/live-chip\.ts:1:/);

  assert.deepEqual(check({ 'dashboard/features/run/chip.ts': "const ok = visit.decision === 'decision: ok';\n" }), []);
  assert.deepEqual(check({ 'dashboard/features/run/chip.test.ts': 'const line = log.match(/^decision: ok/m);\n' }), []);
});

test('only the naming module builds branch names, commit messages and titles', () => {
  const text =
    'const branch = `feature/${key}`;\nconst message = `feat(${key}): ${summary}`;\nrenderTemplate(format, values);\n';

  assert.equal(check({ 'server/src/steps/commit/commit.step.ts': text }).length, 3);
  assert.deepEqual(check({ 'server/src/git/naming/git-names.ts': text }), []);
  assert.deepEqual(check({ 'server/src/steps/commit/commit.step.spec.ts': text }), []);
  assert.deepEqual(check({ 'server/src/testing/flow-harness.ts': text }), []);
});

test('findViolations reports a folder that holds a 13th product file', () => {
  const files = Array.from({ length: 13 }, (_, index) => `server/src/pipeline/file-${index}.ts`);
  const root = makeRoot(Object.fromEntries(files.map((file) => [file, ''])));

  assert.deepEqual(findViolations({ root, rules: { ...rules, folders }, files }), [
    'server/src/pipeline: 13 product files, at most 12',
  ]);
});

test('reports a line with two sentences in a file the docs list names', () => {
  const root = makeRoot({
    '.swarmloop.json': '{ "docs": ["docs/"] }\n',
    'docs/a.md': 'One sentence.\nTwo here. Not one.\n',
  });

  const violations = findViolations({ root, rules, files: ['docs/a.md'] });

  assert.deepEqual(violations, ['docs/a.md:2: two sentences on one line']);
});

test('findViolations with the real root rule reports a stray file at the root and not one in an allowed folder', () => {
  const files = ['stray.txt', 'docs/page.md'];
  const root = makeRoot(Object.fromEntries(files.map((file) => [file, 'One sentence.\n'])));

  assert.deepEqual(findViolations({ root, rules: { ...rules, root: rootRule }, files }), [
    'stray.txt: not allowed at the repository root, put it in the folder of its responsibility',
  ]);
});
