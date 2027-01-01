import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const eslint = new ESLint({ cwd: root });

// The messages of the door rules whose key starts with `door`, for one file path and one text.
async function messages(door, filePath, code) {
  const [result] = await eslint.lintText(code, { filePath: join(root, filePath) });
  assert.deepEqual(
    result.messages.filter((message) => message.fatal),
    [],
    `${filePath} parses`,
  );
  return result.messages.filter((message) => message.ruleId?.startsWith(`door/${door}`));
}

async function count(door, filePath, code) {
  return (await messages(door, filePath, code)).length;
}

// A class that declares the receivers a body uses with the type the tree gives them.
function inClass(parameters, body) {
  return `export class Subject {\n  constructor(${parameters}) {}\n  async run(): Promise<void> {\n${body}\n  }\n}\n`;
}

async function assertAllowed(door, files, code) {
  for (const file of files) {
    assert.equal(await count(door, file, code), 0, file);
  }
}

test('the agent launcher is used only by its door, the turn runner included', async () => {
  const use = "import { AgentLauncher } from './agent-launcher';\n";

  assert.equal(await count('agent-launcher', 'server/src/steps/research/research.step.ts', use), 1);
  assert.equal(await count('agent-launcher', 'server/src/pipeline/backlog/planner/turns/turn-runner.ts', use), 1);
  await assertAllowed(
    'agent-launcher',
    [
      'server/src/steps/shared/agent-start/agent-door.ts',
      'server/src/steps/shared/agent-start/agent-launcher.ts',
      'server/src/pipeline/pipeline.module.ts',
      'server/src/pipeline/lifecycle/run-settler.ts',
      'server/src/steps/research/research.step.spec.ts',
    ],
    use,
  );
});

test('the agent launcher is found under an import alias, as a type and as a constructor parameter', async () => {
  const path = 'server/src/steps/research/research.step.ts';
  const alias = "import { AgentLauncher as Starter } from './agent-launcher';\nexport const start = new Starter();\n";
  const typed = inClass('private readonly launcher: AgentLauncher', '    await this.launcher.start();');

  assert.equal(await count('agent-launcher', path, alias), 2);
  assert.equal(await count('agent-launcher', path, typed), 1);
});

test('a name that only defines or labels the launcher is not a use of it', async () => {
  const path = 'server/src/steps/research/research.step.ts';
  const code =
    "export const names = { AgentLauncher: 'x' };\nexport class Row { AgentLauncher = 1; }\nlog('AgentLauncher');\n";

  assert.equal(await count('agent-launcher', path, code), 0);
});

test('a state is derived only in the run state module', async () => {
  const use = 'const { state } = deriveState(run, facts);\n';

  assert.equal(await count('derive-state', 'server/src/api/run-view/flow/waiting.ts', use), 1);
  assert.equal(
    await count('derive-state', 'server/src/pipeline/foo.spec.ts', 'expect(deriveState(run).state).toBe(x);\n'),
    1,
  );
  assert.equal(await count('derive-state', 'server/src/pipeline/bar.ts', 'const { state } = storedState(run);\n'), 0);
  assert.equal(await count('derive-state', 'server/src/history/run-state.ts', 'function deriveState(run) {}\n'), 0);
  assert.equal(await count('derive-state', 'server/src/history/run-state.spec.ts', use), 0);
});

test('an outside-wait test fails in any form, and model-host-unavailable.ts and a spec keep theirs', async () => {
  const lines = [
    'if (!(error instanceof ModelHostUnavailable)) {}',
    'if (error instanceof HostUnavailable) throw error;',
    'if (error instanceof RuntimeLimit) return null;',
  ];
  const code = `export function check(error: unknown) {\n${lines.join('\n')}\n}\n`;
  const held = 'const kind = HostUnavailable;\nexport const is = (error: unknown) => error instanceof kind;\n';
  const aliased =
    "import { RuntimeLimit as Limit } from './limit';\nexport const is = (e: unknown) => e instanceof Limit;\n";

  assert.equal(await count('outside-wait-test', 'server/src/pipeline/x.ts', code), 3);
  assert.equal(await count('outside-wait-test', 'server/src/pipeline/x.ts', held), 1);
  assert.equal(await count('outside-wait-test', 'server/src/pipeline/x.ts', aliased), 1);
  await assertAllowed(
    'outside-wait-test',
    ['server/src/steps/shared/limits/model-host-unavailable.ts', 'server/src/pipeline/x.spec.ts'],
    code,
  );
});

test('a resume is accepted or a run started only in the start gate', async () => {
  const resume = inClass(
    'private readonly commands: CommandService',
    "    await this.commands.accept('resume', run.key, {}, {});",
  );
  const submit = inClass(
    'private readonly commands: CommandService',
    "    await this.commands.submit('resume', key, payload);",
  );
  const detached = inClass('private readonly pipeline: Pipeline', '    await this.pipeline.startDetached(run.key);');
  const rebase = inClass(
    'private readonly commands: CommandService',
    "    await this.commands.accept('rebase', run.key, {});",
  );
  const gate = [
    'server/src/pipeline/commands/start-gate.ts',
    'server/src/api/run-commands/run-commands.service.ts',
    'server/src/pipeline/pipeline.service.ts',
    'server/src/pipeline/lifecycle/run-lifecycle.ts',
  ];

  assert.equal(await count('start-gate', 'server/src/pipeline/subtasks/port.ts', resume), 1);
  assert.equal(await count('start-gate', 'server/src/pipeline/subtasks/port.ts', submit), 1);
  assert.equal(await count('start-gate', 'server/src/pipeline/reconciler/resumes.ts', detached), 1);
  assert.equal(await count('start-gate', 'server/src/pipeline/subtasks/rebases.ts', rebase), 0);
  await assertAllowed('start-gate', [...gate, 'server/src/pipeline/subtasks/port.spec.ts'], resume + submit + detached);
});

test('a command type that is not written out is sent through the start gate, and the planner act sender may send it', async () => {
  const variable = inClass(
    'private readonly commands: CommandService',
    '    await this.commands.submit(act.command, key, payload, options);',
  );

  assert.equal(await count('start-gate', 'server/src/pipeline/reconciler/resumes.ts', variable), 1);
  assert.equal(await count('start-gate', 'server/src/pipeline/planner/act-sender.ts', variable), 0);
  assert.equal(await count('start-gate', 'server/src/pipeline/reconciler/resumes.spec.ts', variable), 0);
});

test('a resume that goes through a const or a command service held in a const fails', async () => {
  const path = 'server/src/pipeline/reconciler/resumes.ts';
  const constant = inClass(
    'private readonly commands: CommandService',
    "    const type = 'resume';\n    await this.commands.accept(type, run.key, {});",
  );
  const held = inClass(
    'private readonly commands: CommandService',
    '    const commands = this.commands;\n    await commands.submit(act.command, key, payload);',
  );
  const written = inClass(
    'private readonly commands: CommandService',
    "    const commands = this.commands;\n    await commands.submit('rebase', key, payload);",
  );

  assert.equal(await count('start-gate', path, constant), 1);
  assert.equal(await count('start-gate', path, held), 1);
  assert.equal(await count('start-gate', path, written), 0);
});

test('a command service fetched from the container has no declared type, so the flow harness person helper passes', async () => {
  const harness =
    'export function make(harness: Harness, key: string) {\n  return {\n    person: async (action) => {\n      await harness.app.app.get(CommandService).submit(action, key, { ...PERSON_RESUME });\n    },\n  };\n}\n';

  assert.equal(await count('start-gate-resume', 'server/src/testing/flow-harness.ts', harness), 0);
});

test('only subtask rebases send a part its move as its parent', async () => {
  const text = 'await this.rebase(part, { byParent: true });';
  const constant = 'const byParent = true;\nawait this.rebase(part, { byParent });';
  const wrap = (body) => `export async function move(part: unknown): Promise<void> {\n${body}\n}\n`;

  assert.equal(await count('by-parent', 'server/src/pipeline/lifecycle/run-driver.ts', wrap(text)), 1);
  assert.equal(await count('by-parent', 'server/src/pipeline/lifecycle/run-driver.ts', wrap(constant)), 1);
  assert.equal(
    await count(
      'by-parent',
      'server/src/pipeline/lifecycle/run-driver.ts',
      wrap('await this.rebase(part, { byParent: false });'),
    ),
    0,
  );
  await assertAllowed(
    'by-parent',
    ['server/src/pipeline/subtasks/rebases.ts', 'server/src/pipeline/subtasks/rebases.spec.ts'],
    wrap(text),
  );
});

test('only the epic main door decides which epic takes main, however the answer is read', async () => {
  const call = 'const takes = await this.rebaser.takesMain(epic);\n';
  const destructured = 'const { takesMain } = this.rebaser;\n';

  assert.equal(await count('takes-main', 'server/src/steps/checks/checks.step.ts', call), 1);
  assert.equal(await count('takes-main', 'server/src/steps/checks/checks.step.ts', destructured), 1);
  await assertAllowed(
    'takes-main',
    [
      'server/src/steps/shared/epics/epic-between-passes.ts',
      'server/src/steps/run-rebase.ts',
      'server/src/pipeline/backlog/main/epic-main-moves.ts',
      'server/src/steps/run-rebase.spec.ts',
    ],
    call + destructured,
  );
});

test('only the own-change files say what a move carries, on one line or over several', async () => {
  const onto = "await git(['-C', path, 'rebase', '--onto', base, old]);";
  const mergeBase = "await git(['merge-base', 'HEAD', tip]);";
  const split = "await git([\n  'merge-base',\n  'HEAD',\n  tip,\n]);";
  const flag = "const flag = '--onto';\nawait git(['rebase', flag, base]);";
  const wrap = (body) => `export async function move(): Promise<void> {\n${body}\n}\n`;
  const path = 'server/src/pipeline/lifecycle/run-driver.ts';

  assert.equal(await count('own-change', path, wrap(onto)), 1);
  assert.equal(await count('own-change', path, wrap(mergeBase)), 1);
  assert.equal(await count('own-change', path, wrap(split)), 1);
  assert.equal(await count('own-change', path, wrap(flag)), 1);
  assert.equal(await count('own-change', path, wrap("await git(['merge-base', tip, 'HEAD']);")), 0);
  await assertAllowed(
    'own-change',
    [
      'server/src/git/rebase/carry/own-change.ts',
      'server/src/pipeline/merges/parent-tree-sync.ts',
      'server/src/pipeline/parent-tree-sync.spec.ts',
    ],
    wrap(onto + mergeBase),
  );
});

test('only start-waits records the wait of an agent start', async () => {
  const text = inClass('private readonly facts: Facts', '    await this.facts.recordStartWait(run, wait);');

  assert.equal(await count('start-wait', 'server/src/steps/implement/implement.step.ts', text), 1);
  await assertAllowed(
    'start-wait',
    ['server/src/steps/shared/agent-start/start-waits.ts', 'server/src/steps/shared/agent-start/start-waits.spec.ts'],
    text,
  );
});

test('a call of the start wait or of a detached start fails through a const or a destructured name, a reference does not', async () => {
  const path = 'server/src/steps/implement/implement.step.ts';
  const held =
    'export function go(run: Run, wait: unknown) {\n  const record = run.recordStartWait;\n  return record(wait);\n}\n';
  const destructured =
    'export function go(run: Run, wait: unknown) {\n  const { recordStartWait } = run;\n  return recordStartWait(wait);\n}\n';
  const passed = 'export function go(run: Run) {\n  starts.register(run.key, run.recordStartWait);\n}\n';
  const bound =
    "export const original = pipeline.startDetached.bind(pipeline);\njest.spyOn(pipeline, 'startDetached');\n";

  assert.equal(await count('start-wait', path, held), 1);
  assert.equal(await count('start-wait', path, destructured), 1);
  assert.equal(await count('start-wait', path, passed), 0);
  assert.equal(await count('start-gate-detached', 'server/src/testing/fakes/fake-runtime.ts', bound), 0);
});

test('the log document is written and read only by the launcher and the live view', async () => {
  const kind = "export const part = { documents: [{ kind: 'log', fileName: '', body }] };\n";
  const artifact = 'export const part = { documents: [{ kind: ARTIFACTS.log.kind, fileName: "", body }] };\n';
  const constant = "const kind = 'log';\nexport const part = { documents: [{ kind, body }] };\n";
  const destructured = 'const { log } = ARTIFACTS;\n';
  const reader = "export const is = (document: { kind: string }) => document.kind === 'log';\n";

  assert.equal(await count('log-document', 'server/src/steps/shared/model-visit.ts', kind), 1);
  assert.equal(await count('log-document', 'server/src/steps/shared/limit-failover.ts', artifact), 1);
  assert.equal(await count('log-document', 'server/src/steps/shared/limit-failover.ts', constant), 1);
  assert.equal(await count('log-document', 'server/src/steps/shared/limit-failover.ts', destructured), 1);
  assert.equal(await count('log-document', 'server/src/api/run-queries/log.ts', reader), 0);
  await assertAllowed(
    'log-document',
    ['server/src/api/run-view/visits/live.ts', 'server/src/api/run-queries/runs-flow.service.spec.ts'],
    kind + artifact,
  );
});

test('only the checks step and the environment call the server checks, on any value of that type', async () => {
  const call = inClass(
    'private readonly environments: EnvironmentService',
    '    await this.environments.check(place);',
  );
  const held = inClass(
    'private readonly environments: EnvironmentService',
    '    const environments = this.environments;\n    await environments.check(place);',
  );
  const base =
    'export async function run(environments: ProjectEnvironments, place: unknown): Promise<void> {\n  await environments.check(place);\n}\n';
  const destructured = inClass(
    'private readonly environments: EnvironmentService',
    '    const { check } = this.environments;',
  );
  const other = inClass('private readonly environments: Registry', '    await this.environments.check(place);');

  for (const text of [call, held, base, destructured]) {
    assert.equal(await count('server-checks', 'server/src/steps/implement/implement.step.ts', text), 1);
  }
  assert.equal(await count('server-checks', 'server/src/steps/implement/implement.step.ts', other), 0);
  assert.equal(await count('server-checks', 'server/src/steps/implement/improve.step.ts', call), 1);
  await assertAllowed(
    'server-checks',
    [
      'server/src/steps/checks/checks.step.ts',
      'server/src/environment/project/environments.ts',
      'server/src/steps/implement/implement.step.spec.ts',
    ],
    call + held,
  );
});

test('a second table from a state to an icon fails, split over lines too, and run-state-word keeps its own', async () => {
  const table = 'const LOOK: Record<SubtaskStatus, typeof PlayIcon> = {};\n';
  const split = 'const LOOK: Record<\n  RunState,\n  ComponentType<SvgIconProps>\n> = {};\n';
  const indexed = "const LOOK: Record<TaskEntry['status'], Icon> = {};\n";
  const counts = 'const n: Partial<Record<SubtaskStatus, number>> = {};\n';

  for (const text of [table, split, indexed]) {
    assert.equal(await count('state-icon-table', 'dashboard/features/run/flow/run-screen/task-look.ts', text), 1);
  }
  assert.equal(await count('state-icon-table', 'dashboard/features/run/flow/run-screen/counts.ts', counts), 0);
  await assertAllowed(
    'state-icon-table',
    [
      'dashboard/components/ui/status/state-icon.tsx',
      'dashboard/components/ui/status/state-icon.test.tsx',
      'dashboard/test/look.ts',
    ],
    table,
  );
});

test('the server checks are called through a member of a typed parameter or a narrowed type, and another type is not', async () => {
  const path = 'server/src/steps/implement/x.ts';
  const narrowed =
    "export async function run(environments: Pick<ProjectEnvironments, 'check'>, place: unknown): Promise<void> {\n  await environments.check(place);\n}\n";
  const literal =
    'export async function run(deps: { environments: EnvironmentService }, place: unknown): Promise<void> {\n  await deps.environments.check(place);\n}\n';
  const declared =
    'interface Deps {\n  environments: EnvironmentService;\n}\nexport async function run(deps: Deps, place: unknown): Promise<void> {\n  await deps.environments.check(place);\n}\n';
  const other =
    'export async function run(deps: { checker: Checker }, place: unknown): Promise<void> {\n  await deps.checker.check(place);\n}\n';

  for (const text of [narrowed, literal, declared]) {
    assert.equal(await count('server-checks', path, text), 1);
  }
  assert.equal(await count('server-checks', path, other), 0);
});

test('the input door fails an input of a controller or gateway without input(schema)', async () => {
  const path = 'server/src/api/x.controller.ts';
  const controller = (parameter) =>
    `@Controller('x')\nexport class XController {\n  @Post()\n  run(${parameter}): void {}\n}\n`;
  const gateway = (parameter) =>
    `@WebSocketGateway()\nexport class XGateway {\n  @SubscribeMessage('m')\n  run(${parameter}): void {}\n}\n`;

  for (const bad of ['@Body() body: X', "@Query('x') x: string", "@Param('id', ParseIntPipe) id: number"]) {
    assert.equal(await count('input-schema', path, controller(bad)), 1, bad);
  }
  assert.equal(await count('input-schema', path, gateway('@MessageBody() body: X, @ConnectedSocket() c: S')), 1);
  assert.equal(await count('input-schema', path, gateway('body: X')), 1);
  const good = "@Body(input(schema)) a: X, @Query(input(schema)) b: X, @Param('id', input(schema)) c: X";
  assert.equal(await count('input-schema', path, controller(good)), 0);
  assert.equal(
    await count('input-schema', path, gateway('@MessageBody(input(schema)) b: X, @ConnectedSocket() c: S')),
    0,
  );
});

test('the input door skips a class that is no controller or gateway, and specs', async () => {
  const plain = 'export class X {\n  run(@Body() body: X): void {}\n}\n';
  const spec = "@Controller('x')\nexport class XController {\n  run(@Body() body: X): void {}\n}\n";

  assert.equal(await count('input-schema', 'server/src/api/x.ts', plain), 0);
  assert.equal(await count('input-schema', 'server/src/api/x.controller.spec.ts', spec), 0);
});

const STEP_HEADER = [
  "import { Repository } from 'typeorm';",
  "import { StepStatEntity } from '../stats/step-stat.entity';",
  "import { FINISHED_ROW, finishedSql } from '../stats/finished';",
].join('\n');
const STEP_READ_PATH = 'server/src/history/visits/probe.ts';

test('a read of step rows fails without the finished definition, for each read form', async () => {
  const forms = {
    'manager find': `export async function read(manager: EntityManager) {\n  await manager.find(StepStatEntity, { where: { runId: 1 } });\n}\n`,
    'repository findOneBy': `export class Reader {\n  constructor(private readonly stepStats: Repository<StepStatEntity>) {}\n  async read() {\n    await this.stepStats.findOneBy({ runId: 1 });\n  }\n}\n`,
    'query builder': `export class Reader {\n  constructor(private readonly stepStats: Repository<StepStatEntity>) {}\n  async read() {\n    await this.stepStats.createQueryBuilder('stat').where('stat.runId = 1').getMany();\n  }\n}\n`,
    'plain SQL':
      "export async function read(data: DataSource) {\n  await data.query('SELECT id FROM step_stats WHERE run_id = 1');\n}\n",
    'lower-case quoted SQL': 'export const sql = `select id from "step_stats" s where s.run_id = 1`;\n',
    'two subqueries and one condition':
      "export const sql = `SELECT (SELECT 1 FROM step_stats a WHERE a.x = 1), (SELECT 1 FROM step_stats b WHERE ${finishedSql('b')})`;\n",
  };
  for (const [form, body] of Object.entries(forms)) {
    assert.equal(await count('step-stats-read', STEP_READ_PATH, `${STEP_HEADER}\n${body}`), 1, form);
  }
});

test('a read of step rows passes with the finished definition', async () => {
  const forms = {
    'manager find': `export async function read(manager: EntityManager) {\n  await manager.find(StepStatEntity, { where: { runId: 1, ...FINISHED_ROW } });\n}\n`,
    'repository findOneBy': `export class Reader {\n  constructor(private readonly stepStats: Repository<StepStatEntity>) {}\n  async read() {\n    await this.stepStats.findOneBy({ runId: 1, ...FINISHED_ROW });\n  }\n}\n`,
    'query builder': `export class Reader {\n  constructor(private readonly stepStats: Repository<StepStatEntity>) {}\n  async read() {\n    await this.stepStats.createQueryBuilder('stat').where('stat.runId = 1').andWhere(finishedSql('stat')).getMany();\n  }\n}\n`,
    'plain SQL':
      "export async function read(data: DataSource) {\n  await data.query(`SELECT id FROM step_stats WHERE ${finishedSql('step_stats')}`);\n}\n",
  };
  for (const [form, body] of Object.entries(forms)) {
    assert.equal(await count('step-stats-read', STEP_READ_PATH, `${STEP_HEADER}\n${body}`), 0, form);
  }
});

test('a write of step rows passes, with or without the finished definition', async () => {
  const writes = [
    "export async function write(data: DataSource) {\n  await data.query('UPDATE step_stats SET kept = 1 WHERE run_id = 1');\n}\n",
    "export async function write(data: DataSource) {\n  await data.query('DELETE FROM step_stats WHERE run_id = 1');\n}\n",
    'export async function write(manager: EntityManager) {\n  await manager.save(StepStatEntity, {});\n  await manager.delete(StepStatEntity, { runId: 1 });\n}\n',
  ];
  for (const body of writes) {
    assert.equal(await count('step-stats-read', STEP_READ_PATH, `${STEP_HEADER}\n${body}`), 0, body);
  }
});

test('the files that read every row of a step, and specs, pass the step-row door', async () => {
  const unfinished = `${STEP_HEADER}\nexport async function read(manager: EntityManager) {\n  await manager.find(StepStatEntity, { where: { runId: 1 } });\n}\n`;

  await assertAllowed(
    'step-stats-read',
    [
      'server/src/history/step-status.ts',
      'server/src/history/runs/run-removal.ts',
      'server/src/history/migrations/postgres/1803700000000-open-step-rows.ts',
      'server/src/history/visits/visit.repository.spec.ts',
    ],
    unfinished,
  );
});

test('a repository or join read of step rows fails without the finished definition, and passes with it', async () => {
  const forms = {
    'repository findAndCountBy': `export class Reader {\n  constructor(private readonly stepStats: Repository<StepStatEntity>) {}\n  async read() {\n    await this.stepStats.findAndCountBy({ runId: 1 });\n  }\n}\n`,
    'manager sum': `export async function read(manager: EntityManager) {\n  await manager.sum(StepStatEntity, 'usd', { runId: 1 });\n}\n`,
    'join with select': `export async function read(runs: SelectQueryBuilder<RunEntity>) {\n  await runs.leftJoinAndSelect(StepStatEntity, 'stat', 'stat.runId = run.id').getMany();\n}\n`,
    'join with map': `export async function read(runs: SelectQueryBuilder<RunEntity>) {\n  await runs.innerJoinAndMapMany('run.steps', StepStatEntity, 'stat', 'stat.runId = run.id').getMany();\n}\n`,
  };
  for (const [form, body] of Object.entries(forms)) {
    assert.equal(await count('step-stats-read', STEP_READ_PATH, `${STEP_HEADER}\n${body}`), 1, form);
  }
  const joined = `export async function read(runs: SelectQueryBuilder<RunEntity>) {\n  await runs.leftJoinAndSelect(StepStatEntity, 'stat', 'stat.runId = run.id').andWhere(finishedSql('stat')).getMany();\n}\n`;
  assert.equal(await count('step-stats-read', STEP_READ_PATH, `${STEP_HEADER}\n${joined}`), 0);
  const counted = `export async function read(stepStats: Repository<StepStatEntity>) {\n  await stepStats.findAndCountBy({ runId: 1, ...FINISHED_ROW });\n}\n`;
  assert.equal(await count('step-stats-read', STEP_READ_PATH, `${STEP_HEADER}\n${counted}`), 0);
});

test('a write of a step status fails outside the status module, for each write form', async () => {
  const forms = {
    'repository save': `export class Writer {\n  constructor(private readonly stepStats: Repository<StepStatEntity>) {}\n  async write() {\n    await this.stepStats.save({ runId: 1, step: 'plan', status: 'running' });\n  }\n}\n`,
    'manager save': `export async function write(manager: EntityManager) {\n  await manager.save(StepStatEntity, { runId: 1, status: 'running' });\n}\n`,
    'manager insert': `export async function write(manager: EntityManager) {\n  await manager.insert(StepStatEntity, { runId: 1, status: 'running' });\n}\n`,
    'query builder insert': `export async function write(manager: EntityManager) {\n  await manager.createQueryBuilder().insert().into(StepStatEntity).values({ runId: 1 }).execute();\n}\n`,
    'repository update with status': `export class Writer {\n  constructor(private readonly stepStats: Repository<StepStatEntity>) {}\n  async write() {\n    await this.stepStats.update(1, { status: 'done' });\n  }\n}\n`,
    'query builder set with status': `export class Writer {\n  constructor(private readonly stepStats: Repository<StepStatEntity>) {}\n  async write() {\n    await this.stepStats.createQueryBuilder().update().set({ status: 'done' }).where('id = 1').execute();\n  }\n}\n`,
    'raw insert':
      "export async function write(data: DataSource) {\n  await data.query('INSERT INTO step_stats (run_id, step, status) VALUES (1, 1, 1)');\n}\n",
    'raw update of status':
      'export async function write(data: DataSource) {\n  await data.query("UPDATE step_stats SET status = \'done\' WHERE id = 1");\n}\n',
    'raw update of a quoted status':
      'export async function write(data: DataSource) {\n  await data.query(`UPDATE "step_stats" SET "status" = 0 WHERE id = 1`);\n}\n',
    'raw update of a status through an alias':
      'export async function write(data: DataSource) {\n  await data.query(`UPDATE step_stats AS s SET status = 0 WHERE s.id = 1`);\n}\n',
    'manager update of a status with criteria':
      "export async function write(manager: EntityManager) {\n  await manager.update(StepStatEntity, { id: 1 }, { status: 'done' });\n}\n",
    'update of a status on the entity query builder':
      "export class Writer {\n  constructor(private readonly stepStats: Repository<StepStatEntity>) {}\n  async write() {\n    await this.stepStats.createQueryBuilder().update(StepStatEntity).set({ status: 'done' }).where('id = 1').execute();\n  }\n}\n",
  };
  for (const [form, body] of Object.entries(forms)) {
    assert.equal(await count('step-status-write', STEP_READ_PATH, `${STEP_HEADER}\n${body}`), 1, form);
  }
});

test('the step table writes that leave the status alone pass, and the status module and migrations are allowed', async () => {
  const allowed = [
    "export async function write(data: DataSource) {\n  await data.query('DELETE FROM step_stats WHERE run_id = 1');\n}\n",
    "export async function write(data: DataSource) {\n  await data.query('UPDATE step_stats SET kept = 1 WHERE run_id = 1 AND status = 1');\n}\n",
    'export async function write(manager: EntityManager) {\n  await manager.delete(StepStatEntity, { runId: 1 });\n  await manager.update(RunEntity, { id: 1 }, { status: "done" });\n}\n',
    'export class Writer {\n  constructor(private readonly stepStats: Repository<StepStatEntity>) {}\n  async write() {\n    await this.stepStats.update({ id: 1 }, { kept: 1 });\n  }\n}\n',
    'export class Writer {\n  constructor(private readonly stepStats: Repository<StepStatEntity>) {}\n  async write() {\n    await this.stepStats.createQueryBuilder().update(StepStatEntity).set({ kept: 1 }).where("id = 1").execute();\n  }\n}\n',
    'export async function write(data: DataSource) {\n  await data.query(`UPDATE step_stats AS s SET kept = 1 WHERE s.status = 1`);\n}\n',
    'export async function write(manager: EntityManager) {\n  await manager.update(StepStatEntity, 1, { kept: 1 });\n}\n',
  ];
  for (const body of allowed) {
    assert.equal(await count('step-status-write', STEP_READ_PATH, `${STEP_HEADER}\n${body}`), 0, body);
  }
  await assertAllowed(
    'step-status-write',
    ['server/src/history/step-status.ts', 'server/src/history/migrations/postgres/1803800000000-step-statuses.ts'],
    `${STEP_HEADER}\nexport async function write(data: DataSource) {\n  await data.query("UPDATE step_stats SET status = 'done'");\n}\n`,
  );
});
