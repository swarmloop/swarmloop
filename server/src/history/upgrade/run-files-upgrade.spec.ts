import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import { AppConfig } from '../../config/env/env';
import { testEnv } from '../../config/env/env.spec-helpers';
import { RetentionSetting } from '../accounts/retention-setting';
import { ServerSettingRepository } from '../accounts/server-setting.repository';
import { StepEventLog } from '../documents/step-event.log';
import { repositoryDatabase } from '../repository.spec-helpers';
import { RunRepository } from '../runs/run.repository';
import { AgentStepRepository } from '../visits/agent-step.repository';
import { LegacyFiles } from './legacy-files';
import { OutputImport } from './output-import';
import { RunFilesUpgrade } from './run-files-upgrade';
import { StateImport } from './state-import';
import { legacyFile, seedFinishedRun, seedPlannerKey } from './upgrade.spec-helpers';

const SESSION = JSON.stringify({
  chatId: 'chat-1',
  runtime: 'claude',
  model: 'opus',
  resumed: false,
  completed: false,
});
const STREAM = `${JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'hello' }] } })}\nprocess exited 0\n`;

describe('RunFilesUpgrade', () => {
  let db: Awaited<ReturnType<typeof repositoryDatabase>>;

  beforeEach(async () => {
    db = await repositoryDatabase();
    await seedFinishedRun(db, 'run-1', 1);
  });

  afterEach(() => db.close());

  const data = (...parts: string[]) => join(db.root, 'data', ...parts);
  const folder = (key: string, ...parts: string[]) => data('runs', key, ...parts);
  const upgrade = (legacyDays: number | null = null) => {
    const settings = db.app.get(ServerSettingRepository);
    const retention = new RetentionSetting(settings, new AppConfig(testEnv({ LEGACY_RETAIN_DONE_DAYS: legacyDays })));
    return new RunFilesUpgrade(
      settings,
      retention,
      db.app.get(LegacyFiles),
      db.app.get(StateImport),
      db.app.get(OutputImport),
      db.config,
      db.clock,
    );
  };

  it('moves the logs and agent home of a run, and a shell output and a check log, into the run folder', async () => {
    legacyFile(db, 'run-logs/run-1/implement-a-command-0-log.txt', 'check\n');
    legacyFile(db, 'agent-state/run-1/implement/chat.db', 'chat\n');
    legacyFile(db, 'run-1-setup-output.txt', 'setup\n');
    legacyFile(db, 'run-1-checks-output.txt', 'checks\n');
    legacyFile(db, 'run-1-checks-att-1-command-3-log.txt', 'flat\n');
    await upgrade().run();
    expect(readFileSync(folder('run-1', 'logs', 'implement-a-command-0-log.txt'), 'utf8')).toBe('check\n');
    expect(readFileSync(folder('run-1', 'agent-state', 'implement', 'chat.db'), 'utf8')).toBe('chat\n');
    expect(readFileSync(folder('run-1', 'logs', 'setup-output-log.txt'), 'utf8')).toBe('setup\n');
    expect(readFileSync(folder('run-1', 'logs', 'checks-output-log.txt'), 'utf8')).toBe('checks\n');
    expect(readFileSync(folder('run-1', 'logs', 'checks-att-1-command-3-log.txt'), 'utf8')).toBe('flat\n');
    expect(existsSync(data('run-logs', 'run-1'))).toBe(false);
    expect(existsSync(data('agent-state', 'run-1'))).toBe(false);
    expect(existsSync(data('run-1-setup-output.txt'))).toBe(false);
  });

  it("moves a planner chat's home with its briefs into the folder of its key", async () => {
    const planner = await seedPlannerKey(db);
    legacyFile(db, `agent-state/${planner}/chat/briefs/task.md`, 'brief\n');
    await upgrade().run();
    expect(readFileSync(folder(planner, 'agent-state', 'chat', 'briefs', 'task.md'), 'utf8')).toBe('brief\n');
  });

  it('stores sessions, launch counts and outputs, and removes those files, the placeholders and the transcripts', async () => {
    const planner = await seedPlannerKey(db);
    legacyFile(db, 'run-1-plan-session.json', SESSION);
    legacyFile(db, 'run-1-plan-launches.txt', '1\n1\n');
    legacyFile(db, 'run-1-implement-att-1-output.txt', STREAM);
    legacyFile(db, 'run-1-code-review-code-att-1-output.txt', 'starting\n');
    legacyFile(db, 'turn-a-backlog-plan-output.txt', 'transcript\n');
    legacyFile(db, `${planner}-chat-session.json`, SESSION);
    await upgrade().run();
    const steps = db.app.get(AgentStepRepository);
    expect((await steps.session('run-1', 'plan'))?.chatId).toBe('chat-1');
    expect((await steps.launchesOf('run-1')).get('plan') ?? 0).toBe(2);
    expect((await steps.session(planner, 'chat'))?.chatId).toBe('chat-1');
    const runId = (await db.app.get(RunRepository).findRun('run-1'))!.id;
    expect(await db.app.get(StepEventLog).agentText(runId, 'implement', 'att-1')).toEqual(['hello']);
    for (const name of [
      'run-1-plan-session.json',
      'run-1-plan-launches.txt',
      'run-1-implement-att-1-output.txt',
      'run-1-code-review-code-att-1-output.txt',
      'turn-a-backlog-plan-output.txt',
      `${planner}-chat-session.json`,
    ]) {
      expect([name, existsSync(data(name))]).toEqual([name, false]);
    }
  });

  it('removes the files of a run past retention and of a run with no row, but keeps its sessions in the database', async () => {
    await seedFinishedRun(db, 'run-old', 40);
    legacyFile(db, 'run-old-plan-session.json', SESSION);
    legacyFile(db, 'run-old-implement-att-1-output.txt', STREAM);
    legacyFile(db, 'run-old-setup-output.txt');
    legacyFile(db, 'run-logs/run-old/a-log.txt');
    legacyFile(db, 'agent-state/run-old/home/f');
    legacyFile(db, 'gone-2-plan-session.json', SESSION);
    legacyFile(db, 'gone-2-implement-att-1-output.txt', STREAM);
    legacyFile(db, 'agent-state/gone-2/home/f');
    await upgrade().run();
    for (const path of [
      data('run-old-plan-session.json'),
      data('run-old-implement-att-1-output.txt'),
      data('run-old-setup-output.txt'),
      data('run-logs', 'run-old'),
      data('agent-state', 'run-old'),
      data('gone-2-plan-session.json'),
      data('gone-2-implement-att-1-output.txt'),
      data('agent-state', 'gone-2'),
      folder('run-old'),
      folder('gone-2'),
    ]) {
      expect([path, existsSync(path)]).toEqual([path, false]);
    }
    expect((await db.app.get(AgentStepRepository).session('run-old', 'plan'))?.chatId).toBe('chat-1');
    const old = (await db.app.get(RunRepository).findRun('run-old'))!;
    expect(await db.app.get(StepEventLog).agentText(old.id, 'implement', 'att-1')).toEqual([]);
  });

  it('keeps every run when retention is never', async () => {
    await seedFinishedRun(db, 'run-old', 400);
    legacyFile(db, 'run-old-implement-att-1-output.txt', STREAM);
    legacyFile(db, 'run-logs/run-old/a-log.txt', 'log\n');
    await upgrade(0).run();
    const old = (await db.app.get(RunRepository).findRun('run-old'))!;
    expect(await db.app.get(StepEventLog).agentText(old.id, 'implement', 'att-1')).toEqual(['hello']);
    expect(readFileSync(folder('run-old', 'logs', 'a-log.txt'), 'utf8')).toBe('log\n');
  });

  it.each([
    [3, false, false],
    [7, true, false],
    [30, true, true],
  ])('reads the old environment value %s as the retention it keeps runs for', async (days, keepsFive, keepsTwenty) => {
    await seedFinishedRun(db, 'run-5', 5);
    await seedFinishedRun(db, 'run-20', 20);
    legacyFile(db, 'run-logs/run-5/a-log.txt');
    legacyFile(db, 'run-logs/run-20/a-log.txt');
    await upgrade(days).run();
    expect(await db.app.get(ServerSettingRepository).get('retentionDays')).toBe(days);
    expect([existsSync(folder('run-5', 'logs')), existsSync(folder('run-20', 'logs'))]).toEqual([
      keepsFive,
      keepsTwenty,
    ]);
  });

  it('does nothing once it has ended', async () => {
    await upgrade().run();
    legacyFile(db, 'run-1-plan-session.json', SESSION);
    legacyFile(db, 'gone-2-plan-session.json', SESSION);
    await upgrade().run();
    expect(existsSync(data('run-1-plan-session.json'))).toBe(true);
    expect(await db.app.get(AgentStepRepository).session('run-1', 'plan')).toBeNull();
  });

  it('finishes after a crash that left the rows stored and some files removed, and loses nothing', async () => {
    legacyFile(db, 'run-1-plan-session.json', SESSION);
    legacyFile(db, 'run-1-implement-att-1-output.txt', STREAM);
    legacyFile(db, 'run-logs/run-1/a-log.txt', 'log\n');
    const files = await db.app.get(LegacyFiles).list();
    await db.app.get(StateImport).run(files);
    await db.app.get(OutputImport).run(files, 7, db.clock.now());
    writeFileSync(data('run-1-implement-att-1-output.txt'), STREAM);
    await upgrade().run();
    expect(await db.app.get(AgentStepRepository).session('run-1', 'plan')).not.toBeNull();
    const runId = (await db.app.get(RunRepository).findRun('run-1'))!.id;
    expect(await db.app.get(StepEventLog).agentText(runId, 'implement', 'att-1')).toEqual(['hello']);
    expect(readFileSync(folder('run-1', 'logs', 'a-log.txt'), 'utf8')).toBe('log\n');
    expect(existsSync(data('run-1-plan-session.json'))).toBe(false);
  });

  it('leaves a file whose target exists, and a session that is not one, and still ends', async () => {
    legacyFile(db, 'run-1-setup-output.txt', 'old\n');
    mkdirSync(folder('run-1', 'logs'), { recursive: true });
    writeFileSync(folder('run-1', 'logs', 'setup-output-log.txt'), 'new\n');
    legacyFile(db, 'run-1-plan-session.json', 'not json');
    await upgrade().run();
    expect(readFileSync(data('run-1-setup-output.txt'), 'utf8')).toBe('old\n');
    expect(readFileSync(folder('run-1', 'logs', 'setup-output-log.txt'), 'utf8')).toBe('new\n');
    expect(existsSync(data('run-1-plan-session.json'))).toBe(true);
    expect(await db.app.get(ServerSettingRepository).get('runFilesUpgrade')).not.toBeNull();
  });

  it('leaves the database, uploads and the run folders alone', async () => {
    legacyFile(db, 'uploads/run-1-plan-session.json', 'u');
    legacyFile(db, 'runs/run-1/logs/x-log.txt', 'x');
    legacyFile(db, 'swarmloop.sqlite', 'an old install database');
    await upgrade().run();
    expect(existsSync(data('uploads', 'run-1-plan-session.json'))).toBe(true);
    expect(readFileSync(data('swarmloop.sqlite'), 'utf8')).toBe('an old install database');
    expect(existsSync(folder('run-1', 'logs', 'x-log.txt'))).toBe(true);
  });
});
