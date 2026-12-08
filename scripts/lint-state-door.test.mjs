import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const eslint = new ESLint({ cwd: root });

// The reports of the two state doors for one file path and one text.
async function count(filePath, code) {
  const [result] = await eslint.lintText(code, { filePath: join(root, filePath) });
  assert.deepEqual(
    result.messages.filter((message) => message.fatal),
    [],
    `${filePath} parses`,
  );
  return result.messages.filter((message) => /^door\/(history-)?state-write$/.test(message.ruleId)).length;
}

// A class of history that declares the receivers a body uses with the type the tree gives them.
function inHistory(body) {
  const parameters = 'private readonly runs: Repository<RunEntity>, private readonly chats: Repository<ChatEntity>';
  return `export class Subject {\n  constructor(${parameters}) {}\n  async run(manager: EntityManager): Promise<void> {\n${body}\n  }\n}\n`;
}

const HISTORY = 'server/src/history/runs/writer.ts';

test('a write of the state columns of a run fails outside the run state module, and that module, a migration, a column declaration and a spec keep theirs', async () => {
  const failing = {
    'server/src/steps/shared/run-facts.ts':
      'export const q = builder.set({ state: derived.state, stateReason: derived.reason });\n',
    'server/src/steps/shared/refresh.ts':
      'export function refresh(run: Run) {\n  run.stateReason = JSON.stringify(reason);\n}\n',
    'server/src/steps/shared/query.ts': "query('UPDATE runs SET state_reason = ?');\n",
  };
  const passing = {
    'server/src/history/run-state.ts':
      'export function w(run: Run) {\n  run.stateReason = JSON.stringify(reason);\n}\n',
    'server/src/history/migrations/1797700000000-run-state-filled.ts':
      "export const sql = 'UPDATE runs SET state_reason = ?, state = ?';\n",
    'server/src/history/runs/run.entity.ts':
      "export class RunEntity {\n  @Column({ name: 'state_reason', type: 'text', nullable: true })\n  stateReason!: string | null;\n}\n",
    'server/src/history/run-state.spec.ts': 'run.stateReason = null;\n',
    'server/src/steps/shared/read.ts': 'export function read(run: Run) {\n  if (run.stateReason === null) return;\n}\n',
  };

  for (const [file, code] of Object.entries(failing)) {
    assert.equal(await count(file, code), 1, file);
  }
  for (const [file, code] of Object.entries(passing)) {
    assert.equal(await count(file, code), 0, file);
  }
});

test('a write of a run row that names the state in any form fails in history, and the readers and the command rows pass', async () => {
  const failing = {
    'server/src/history/set-spread.ts':
      'export function w(columns: object) {\n  return builder.set({ ...columns });\n}\n',
    'server/src/history/set-wrapped.ts': 'export const q = builder.set({\n  state: derived.state,\n});\n',
    'server/src/history/update-key.ts': inHistory("    await this.runs.update({ id }, { state: 'idle' });"),
    'server/src/history/update-reason.ts': inHistory(
      '    await conditionalUpdate(this.runs, id, { stateReason: reason }, read);',
    ),
    'server/src/history/assign.ts': 'export function w(run: RunEntity) {\n  Object.assign(run, { state });\n}\n',
    'server/src/history/sql.ts': "query(`UPDATE runs SET state = 'idle' WHERE id = ?`);\n",
    'server/src/history/sql-placeholder.ts': 'query(`UPDATE runs SET state = ${quoted(state)}`);\n',
    'server/src/history/reason-key.ts': 'export const stored = { stateReason: reason };\n',
  };
  const passing = {
    'server/src/history/run-state.ts':
      'export const q = builder.set({ state: derived.state, stateReason: derived.reason });\n',
    'server/src/history/migrations/1797700000000-run-state-filled.ts':
      "export const sql = `UPDATE runs SET state = 'idle'`;\n",
    'server/src/history/runs/run.entity.ts': 'export class RunEntity {\n  stateReason!: string | null;\n}\n',
    'server/src/history/runs/conditional-write.ts':
      'export function w(changed: object, extra: object) {\n  return builder.set({ ...changed, ...extra });\n}\n',
    'server/src/history/commands/command.repository.ts': "export const row = { state: 'executing', updatedAt: now };\n",
    'server/src/history/commands/accepted-command.ts': "export const row = { state: 'accepted' };\n",
    'server/src/history/changed.ts': 'export const q = builder.set({ ...changedColumns(run), updatedAt: at });\n',
    'server/src/history/select.ts': 'export const find = { select: { id: true, state: true, stateReason: true } };\n',
    'server/src/history/read.ts': 'export const { state } = storedState(run);\n',
    'server/src/history/set-spec.spec.ts': inHistory('    await this.runs.update({ id }, { state: null });'),
  };

  // The state key and the write of it are two reports where a file names both.
  const reports = { 'server/src/history/update-reason.ts': 2 };
  for (const [file, code] of Object.entries(failing)) {
    assert.equal(await count(file, code), reports[file] ?? 1, file);
  }
  for (const [file, code] of Object.entries(passing)) {
    assert.equal(await count(file, code), 0, file);
  }
});

test('columns held in a variable are read where they were built, in a repository update, a manager update and a query builder', async () => {
  const columns = "    const columns = { state: 'idle' };\n";
  const cases = {
    repository: `${columns}    await this.runs.update({ id }, columns);`,
    manager: `${columns}    await manager.update(RunEntity, id, columns);`,
    builder: `${columns}    await manager.getRepository(RunEntity).createQueryBuilder().update().set(columns);`,
    held: `${columns}    const runs = this.runs;\n    await runs.update({ id }, columns);`,
    conditional: `${columns}    await conditionalUpdate(manager.getRepository(RunEntity), id, columns, read);`,
    reason: '    const columns = { stateReason: null };\n    await this.runs.update({ id }, columns);',
  };

  for (const [name, body] of Object.entries(cases)) {
    assert.equal(await count(HISTORY, inHistory(body)), name === 'reason' ? 2 : 1, name);
  }
});

test('columns built in one const, spread into a second chosen by a condition and written by a query builder fail', async () => {
  const body = [
    "    const base = { state: 'idle' };",
    '    const chosen = quiet ? { ...base } : { ...base, updatedAt: at };',
    '    await manager.getRepository(RunEntity).createQueryBuilder().update().set({ ...chosen });',
  ].join('\n');

  assert.equal(await count(HISTORY, inHistory(body)), 1);
});

test('a run row written with columns of an unknown origin fails, and the columns a callee built pass', async () => {
  const unknown = {
    parameter:
      'export async function w(runs: Repository<RunEntity>, id: number, columns: object) {\n  await runs.update({ id }, columns);\n}\n',
    spread:
      'export async function w(runs: Repository<RunEntity>, id: number, extra: object) {\n  await runs.update({ id }, { ...extra, updatedAt: at });\n}\n',
    builder: 'export function w(columns: object) {\n  return builder.update().set(columns);\n}\n',
    conditional: inHistory('    await conditionalUpdate(this.runs, id, changed, read);'),
  };
  const built = {
    changed: inHistory(
      '    const changed = changedColumns(run);\n    await conditionalUpdate(this.runs, id, changed, read);',
    ),
    claimed: inHistory('    await this.runs.update({ id }, { ...claimedColumns(step, token), runtime });'),
    chosen: inHistory(
      '    await manager.update(RunEntity, id, { ...(planned ? plannedWait(run) : { taskNote: note }) });',
    ),
    another: inHistory('    await this.chats.update({ id }, columns);'),
    map: 'export function w(rows: Map<string, number>, row: string) {\n  rows.set(row, 1);\n}\n',
  };

  for (const [name, code] of Object.entries(unknown)) {
    assert.equal(await count(HISTORY, code), 1, name);
  }
  for (const [name, code] of Object.entries(built)) {
    assert.equal(await count(HISTORY, code), 0, name);
  }
});

test('columns with a state key written to something that is not the run table, and a run assigned from a stored run, pass', async () => {
  const taken = inHistory("    const row = { ...taken, state: 'taken' };\n    await this.chats.insert(row);");
  const assign = 'export function read(run: RunEntity, stored: RunEntity) {\n  Object.assign(run, stored);\n}\n';

  assert.equal(await count('server/src/history/chats/plan-chat.ts', taken), 0);
  assert.equal(await count('server/src/history/runs/run-read.ts', assign), 0);
});

const HELPER = "function columns() {\n  return { state: 'idle' };\n}\n";

test('a run row built by create, inserted by values or given columns by a function of the file fails with a state key', async () => {
  const cases = {
    create: inHistory("    await this.runs.save(this.runs.create({ key, state: 'idle' }));"),
    managerCreate: inHistory("    await manager.save(manager.create(RunEntity, { key, state: 'idle' }));"),
    into: inHistory(
      "    await manager.createQueryBuilder().insert().into(RunEntity).values({ key, state: 'idle' }).execute();",
    ),
    values: inHistory("    await this.runs.createQueryBuilder().insert().values({ state: 'idle' }).execute();"),
    helper: HELPER + inHistory('    await this.runs.update({ id }, columns());'),
    arrow: "const columns = () => ({ state: 'idle' });\n" + inHistory('    await this.runs.update({ id }, columns());'),
    returned: HELPER + inHistory('    const set = columns();\n    await this.runs.update({ id }, set);'),
    open:
      'function columns(extra: object) {\n  return extra;\n}\n' +
      inHistory('    await this.runs.update({ id }, columns(x));'),
  };

  for (const [name, code] of Object.entries(cases)) {
    assert.equal(await count(HISTORY, code), 1, name);
  }
});

test('a function of the file that returns no state column, a call of another file and a table that is not the run table pass', async () => {
  const cases = {
    title:
      "function columns() {\n  return { title: 'x' };\n}\n" +
      inHistory('    await this.runs.update({ id }, columns());'),
    chained:
      'function columns() {\n  return changedColumns(run);\n}\n' +
      inHistory('    await this.runs.update({ id }, columns());'),
    chats: inHistory("    await this.chats.save(this.chats.create({ key, state: 'idle' }));"),
    chatValues: inHistory("    await this.chats.createQueryBuilder().insert().values({ state: 'idle' }).execute();"),
  };

  for (const [name, code] of Object.entries(cases)) {
    assert.equal(await count(HISTORY, code), 0, name);
  }
});
