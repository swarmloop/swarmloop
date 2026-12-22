import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import {
  DOOR_EXCEPTIONS,
  PROCESS_EXCEPTIONS,
  SETTLE_RECEIVERS,
  WAIT_EXCEPTIONS,
} from '../eslint/eslint.spec-rules.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const eslint = new ESLint({ cwd: root });

async function found(filePath, code) {
  const [result] = await eslint.lintText(code, { filePath: join(root, filePath) });
  return result.messages.filter((message) => message.ruleId === 'no-restricted-syntax');
}

const TEST_FILES = [
  'server/src/api/stats.spec.ts',
  'server/src/history/repository.spec-helpers.ts',
  'server/src/testing/fakes/fake-ci.ts',
  'dashboard/features/stats/chart.test.tsx',
  'dashboard/test/raw-json.ts',
];

test('flags real waiting in every kind of test file', async () => {
  const waits = [
    'setTimeout(() => {}, 10);\n',
    'setInterval(() => {}, 10);\n',
    "import { setTimeout as sleep } from 'timers/promises';\nexport const used = sleep;\n",
    "import { setTimeout as sleep } from 'node:timers/promises';\nexport const used = sleep;\n",
    'while (Date.now() < 5) {}\n',
    'for (let i = 0; i < 1; i++) { performance.now(); }\n',
    'do {} while (Date.now() < 5);\n',
  ];
  for (const filePath of TEST_FILES) {
    for (const code of waits) {
      assert.equal((await found(filePath, code)).length, 1, `${filePath}: ${code}`);
    }
  }
});

test('allows setImmediate and a clock read outside a loop', async () => {
  for (const filePath of TEST_FILES) {
    assert.deepEqual(await found(filePath, 'setImmediate(() => {});\nexport const at = Date.now();\n'), [], filePath);
  }
});

test('flags a child_process import and require in a spec and a helper', async () => {
  const codes = [
    "import { execFileSync } from 'child_process';\nexport const used = execFileSync;\n",
    "import { execFileSync } from 'node:child_process';\nexport const used = execFileSync;\n",
    "const { execFileSync } = require('child_process');\nexport const used = execFileSync;\n",
    "const { execFileSync } = require('node:child_process');\nexport const used = execFileSync;\n",
  ];
  for (const filePath of ['server/src/api/stats.spec.ts', 'server/src/history/repository.spec-helpers.ts']) {
    for (const code of codes) {
      assert.equal((await found(filePath, code)).length, 1, `${filePath}: ${code}`);
    }
  }
});

test('allows a process in git-fixture, a whole-flow spec and each listed exception', async () => {
  const code = "import { execFileSync } from 'node:child_process';\nexport const used = execFileSync;\n";
  const allowed = [
    'server/src/testing/git-fixture.ts',
    'server/src/testing/flow-heal.e2e.spec.ts',
    'server/test/e2e/golden-path.e2e.spec.ts',
    ...PROCESS_EXCEPTIONS,
  ];
  for (const filePath of allowed) {
    assert.deepEqual(await found(filePath, code), [], filePath);
  }
});

test('lists exactly the specs and helpers that keep a real process, and each exists', () => {
  assert.equal(PROCESS_EXCEPTIONS.length, 5);
  for (const filePath of PROCESS_EXCEPTIONS) {
    assert.ok(existsSync(join(root, filePath)), filePath);
  }
});

test('still reports the clock in a testing file', async () => {
  assert.equal((await found('server/src/testing/fakes/fake-ci.ts', 'export const at = new Date();\n')).length, 1);
});

test('lifts the wait rule only for the listed test support, and keeps its clock rule', async () => {
  const timer = 'export const t = setTimeout(() => {}, 1);\n';
  assert.equal(WAIT_EXCEPTIONS.length, 1);
  for (const filePath of WAIT_EXCEPTIONS) {
    assert.ok(existsSync(join(root, filePath)), filePath);
    assert.deepEqual(await found(filePath, timer), [], filePath);
    assert.equal((await found(filePath, 'export const at = new Date();\n')).length, 1, filePath);
  }
  assert.equal((await found('server/src/testing/fakes/fake-ci.ts', timer)).length, 1);
});

test('lets TestApp settle through the register with its give-up timer, and still flags a component door in it', async () => {
  const settle =
    'export async function settle(giveUp: Promise<void>) {\n  const timer = setTimeout(() => {}, 1);\n  await backgroundWork.settled(giveUp);\n  clearTimeout(timer);\n}\n';
  const door = 'export async function settle() {\n  await keeper.idle();\n}\n';
  for (const filePath of WAIT_EXCEPTIONS) {
    assert.deepEqual(await found(filePath, settle), [], filePath);
    assert.equal((await found(filePath, door)).length, 1, filePath);
  }
});

test('keeps the dashboard socket and visit-key rules in test files', async () => {
  const socket = 'socket.on("x", () => {});\n';
  for (const filePath of ['dashboard/features/stats/chart.test.tsx', 'dashboard/features/run/flow.test.tsx']) {
    assert.equal((await found(filePath, socket)).length, 1, filePath);
  }
  const key = 'export const view = (rows) => rows.map((row) => <li key={row.id} />);\n';
  assert.equal((await found('dashboard/features/run/flow.test.tsx', key)).length, 1);
});

const ASYNC_DOOR = 'export class Store {\n  async idle(): Promise<void> {}\n}\n';
const PROMISE_DOOR = 'export class Store {\n  settled(): Promise<void> {\n    return Promise.resolve();\n  }\n}\n';
const PRODUCT_FILES = [
  'server/src/pipeline/x.ts',
  'server/src/steps/shared/agent-start/x.ts',
  'server/src/steps/branch/branch.step.ts',
  'server/src/history/run-state.ts',
  'server/src/config/x.ts',
  'server/src/git/git.ts',
  'server/src/testing/flow-harness.ts',
];

test('flags a door method in product code, async or returning a Promise, in every block', async () => {
  const whenIdle =
    'export class Store {\n  whenIdle(key: string): Promise<void> {\n    return Promise.resolve(key);\n  }\n}\n';
  for (const filePath of PRODUCT_FILES) {
    for (const code of [ASYNC_DOOR, PROMISE_DOOR, whenIdle]) {
      assert.equal((await found(filePath, code)).length, 1, `${filePath}: ${code}`);
    }
  }
});

test('allows a synchronous settled method, a function named settled, and the register and TestApp files', async () => {
  const sync = 'export class Log {\n  settled(final: boolean): Block[] {\n    return final ? [] : [];\n  }\n}\n';
  const fn = 'export function settled(task: { status: string }): boolean {\n  return task.status === "done";\n}\n';
  for (const filePath of [...PRODUCT_FILES, 'server/src/contract/readable-log/readable-log.ts']) {
    assert.deepEqual(await found(filePath, sync), [], filePath);
    assert.deepEqual(await found(filePath, fn), [], filePath);
  }
  for (const filePath of ['server/src/core/runtime/background-work.ts', 'server/src/testing/test-app.ts']) {
    assert.deepEqual(await found(filePath, ASYNC_DOOR), [], filePath);
    assert.deepEqual(await found(filePath, PROMISE_DOOR), [], filePath);
  }
});

const SPEC_FILES = [
  'server/src/pipeline/pipeline.service.spec.ts',
  'server/src/testing/faults/settle.spec-helpers.ts',
  'server/src/testing/flow-harness.ts',
  'server/test/e2e/golden-path.e2e.spec.ts',
];
const inFunction = (statement) => `export async function run() {\n  ${statement}\n}\n`;

test('flags a component door, and a settled on a receiver that is not the register or a TestApp, in a spec', async () => {
  const doors = ["await pipeline.whenIdle('k');", 'await keeper.idle();', 'await turns.settled();'];
  for (const filePath of SPEC_FILES) {
    for (const statement of doors) {
      assert.equal((await found(filePath, inFunction(statement))).length, 1, `${filePath}: ${statement}`);
    }
  }
});

test('allows settled through each receiver name the rule takes, and through the nested forms of a TestApp', async () => {
  const waits = [
    'await flow.app.settled();',
    'await this.app.settled();',
    'await app().settled();',
    ...SETTLE_RECEIVERS.map((name) => `await ${name}.settled();`),
  ];
  for (const filePath of SPEC_FILES) {
    for (const statement of waits) {
      assert.deepEqual(await found(filePath, inFunction(statement)), [], `${filePath}: ${statement}`);
    }
  }
});

test('lifts the door rule only for the register spec, which calls its owner handles', async () => {
  const ownerWait = inFunction('await mine.settled();');
  assert.equal(DOOR_EXCEPTIONS.length, 1);
  for (const filePath of DOOR_EXCEPTIONS) {
    assert.ok(existsSync(join(root, filePath)), filePath);
    assert.deepEqual(await found(filePath, ownerWait), [], filePath);
  }
  assert.equal((await found('server/src/pipeline/pipeline.service.spec.ts', ownerWait)).length, 1);
});

test('gives a dashboard test file no door finding', async () => {
  assert.deepEqual(await found('dashboard/features/stats/chart.test.tsx', "await pipeline.whenIdle('k');\n"), []);
});
