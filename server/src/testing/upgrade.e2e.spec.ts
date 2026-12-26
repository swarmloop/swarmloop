import 'reflect-metadata';
import { existsSync, readdirSync, readFileSync, rmSync, statSync } from 'fs';
import { join, relative } from 'path';
import { DataSource } from 'typeorm';
import { RetentionSetting } from '../history/accounts/retention-setting';
import { runFolder } from '../core/files/run-folder';
import type { FlowView, LogPage } from '../contract/api';
import { DocumentRepository } from '../history/documents/document.repository';
import { StepEventLog } from '../history/documents/step-event.log';
import { RunRepository } from '../history/runs/run.repository';
import { LegacyFiles } from '../history/upgrade/legacy-files';
import { OutputImport } from '../history/upgrade/output-import';
import { StateImport } from '../history/upgrade/state-import';
import { legacyFile, seedFinishedRun } from '../history/upgrade/upgrade.spec-helpers';
import { CheckCommandRepository } from '../history/commands/check-command.repository';
import { AgentStepRepository } from '../history/visits/agent-step.repository';
import { VisitRepository } from '../history/visits/visit.repository';
import { createFlowHarness } from './flow-harness';
import { BlockAgentRunner } from './result-answer';
import { rawViewOf } from './raw-view.spec-helpers';
import { remember } from './runs.spec-helpers';
import { normalizeTrace } from './step-trace.spec-helpers';

const KEY = 'PROJ-474';
const OLD = 'PROJ-473';
const RECORDED = join(__dirname, 'recorded', 'raw-view.json');
const RUNTIME = 'claude';

const lines = (...records: unknown[]): string =>
  `${records.map((record) => (typeof record === 'string' ? record : JSON.stringify(record))).join('\n')}\n`;

/** The Claude stream of `raw-view.e2e.spec.ts`, as an old installation wrote it to its output file. */
const CLAUDE_STREAM = lines(
  { type: 'system', subtype: 'init' },
  { type: 'thinking', subtype: 'delta', text: 'I should read the file first.' },
  { type: 'thinking', subtype: 'completed' },
  {
    type: 'assistant',
    message: {
      content: [
        { type: 'text', text: 'I will read the file and run the tests.' },
        { type: 'tool_use', id: 'tu-1', name: 'Read', input: { file_path: '/work/demo/src/field.ts' } },
      ],
    },
  },
  {
    type: 'user',
    message: { content: [{ type: 'tool_result', tool_use_id: 'tu-1', content: 'export const field = 1;' }] },
  },
  {
    type: 'assistant',
    message: { content: [{ type: 'tool_use', id: 'tu-2', name: 'Bash', input: { command: 'npm test' } }] },
  },
  {
    type: 'user',
    message: {
      content: [{ type: 'tool_result', tool_use_id: 'tu-2', is_error: true, content: 'Exit code 2\nfield is not 2' }],
    },
  },
  { type: 'retry', subtype: 'api_retry', attempt: 2 },
  { type: 'result', result: 'The field test fails: it expects 2.' },
  'process exited 0',
);

const SESSION = JSON.stringify({ chatId: 'legacy-chat', runtime: RUNTIME, model: 'opus', resumed: false });

/** The agent of the real steps, noting the chat each launch is told to resume. */
class ChatNotes extends BlockAgentRunner {
  readonly resumed: { step: string; chat: string | null }[] = [];

  override async run(input: Parameters<BlockAgentRunner['run']>[0] & { resumeChatId?: string | null }) {
    this.resumed.push({ step: input.step, chat: input.resumeChatId ?? null });
    return super.run(input);
  }
}

type Flow = Awaited<ReturnType<typeof createFlowHarness>>;

/** Every file under `data/` except the database, as relative paths with their sizes. */
function dataFiles(root: string): string[] {
  const walk = (folder: string): string[] =>
    readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
      const path = join(folder, entry.name);
      return entry.isDirectory() ? walk(path) : [`${relative(root, path)} ${statSync(path).size}`];
    });
  return walk(join(root, 'data'))
    .filter((file) => !file.includes('swarmloop.sqlite'))
    .sort();
}

describe('the one-time upgrade of an installation from before a run kept its files in its own folder', () => {
  let flow: Flow;
  let notes: ChatNotes;
  const root = () => flow.app.root;
  const data = (name: string) => join(root(), 'data', name);

  /** A run at research that has had one research visit, and the old installation's files beside it. Not yet restarted. */
  async function seedOldInstallation(): Promise<void> {
    notes = new ChatNotes();
    flow = await createFlowHarness(KEY, { blocks: notes });
    const { app } = flow.app;
    const runs = app.get(RunRepository);
    const run = await remember(runs, app.get(DocumentRepository), KEY, 'research', 'waiting');
    const at = new Date(flow.app.clock.now()).toISOString();
    await app.get(VisitRepository).finishVisit(run, {
      step: 'research',
      model: 'opus',
      mode: null,
      startedAt: at,
      finishedAt: at,
      durationMs: 1000,
      status: 'ok',
      exitCode: 0,
      killReason: null,
      tokensIn: 1,
      tokensOut: 1,
      usd: 0,
      samples: [],
      document: null,
      resumed: false,
    });
    await runs.change(KEY, (row) => {
      row.activeAttempt = 'att-1';
    });
    await app.get(CheckCommandRepository).add({
      runId: run.id,
      attemptId: 'att-1',
      repo: 'demo',
      command: 'npm test',
      commandIndex: 0,
      status: 'failed',
      exitCode: 1,
    });
    await seedFinishedRun(flow.app, OLD, 40);

    legacyFile(flow.app, `${KEY}-plan-session.json`, SESSION);
    legacyFile(flow.app, `${KEY}-research-launches.txt`, '1\n1\n');
    legacyFile(flow.app, `${KEY}-research-att-1-output.txt`, CLAUDE_STREAM);
    legacyFile(flow.app, `${KEY}-code-review-code-att-1-output.txt`, 'starting\n');
    legacyFile(flow.app, `${KEY}-setup-output.txt`, 'installing\nready\n');
    legacyFile(flow.app, `${KEY}-checks-att-1-command-0-log.txt`, 'npm test\nfield is not 2\n');
    legacyFile(flow.app, 'run-logs/' + KEY + '/pipeline-1-job-0-log.txt', 'job\n');
    legacyFile(flow.app, 'agent-state/' + KEY + '/plan/chat.db', 'chat\n');
    legacyFile(flow.app, 'turn-7-backlog-plan-output.txt', 'planner transcript\n');
    legacyFile(flow.app, `${OLD}-plan-session.json`, SESSION);
    legacyFile(flow.app, `${OLD}-implement-att-1-output.txt`, CLAUDE_STREAM);
    legacyFile(flow.app, `${OLD}-setup-output.txt`, 'old setup\n');
    legacyFile(flow.app, 'run-logs/' + OLD + '/pipeline-1-job-0-log.txt', 'old job\n');
    legacyFile(flow.app, 'agent-state/' + OLD + '/plan/chat.db', 'old chat\n');
    legacyFile(flow.app, 'PROJ-1-plan-session.json', SESSION);
    legacyFile(flow.app, 'PROJ-1-implement-att-1-output.txt', CLAUDE_STREAM);
    legacyFile(flow.app, 'uploads/kept.txt', 'upload\n');
    await forgetUpgrade();
  }

  /** The marker of the pass is cleared, as it is on an installation that has not run the new server yet. */
  async function forgetUpgrade(): Promise<void> {
    await flow.app.app.get(DataSource).query(`DELETE FROM server_settings WHERE key = 'runFilesUpgrade'`);
  }

  afterEach(() => flow.close());

  /** The raw view of the imported attempt is what `raw-view.e2e.spec.ts` recorded for the same stream, read the way it reads. */
  const expectRecordedView = async (): Promise<void> => {
    const recorded = (JSON.parse(readFileSync(RECORDED, 'utf8')) as Record<string, unknown>).claude;
    expect(normalizeTrace(await rawViewOf(flow.app, KEY, 'research'))).toEqual(recorded);
  };

  const log = async (path: string, query = '') => {
    const response = await fetch(`${flow.app.url}/runs/${KEY}/steps/${path}${query}`, { headers: flow.app.auth });
    const page = response.ok ? ((await response.json()) as LogPage) : null;
    return { status: response.status, text: page?.text ?? '', length: page?.length ?? null };
  };
  const chipAttempts = async (name: string): Promise<number | undefined> => {
    const view = (await (await fetch(`${flow.app.url}/runs/${KEY}`, { headers: flow.app.auth })).json()) as FlowView;
    return view.phases.flatMap((phase) => phase.steps).find((chip) => chip.name === name)?.attempts;
  };

  it('boots a seeded old data/ into the new layout, and the run goes on from it', async () => {
    await seedOldInstallation();
    expect(await chipAttempts('research')).toBe(0);
    await flow.restart();

    // The imported chat is the one the next step resumes, and the launch count chip holds.
    expect(await chipAttempts('research')).toBe(1);
    expect((await flow.app.app.get(AgentStepRepository).launchesOf(KEY)).get('research') ?? 0).toBe(2);
    expect((await flow.app.app.get(AgentStepRepository).session(KEY, 'plan'))?.chatId).toBe('legacy-chat');

    // The imported attempt's raw view is the recorded one.
    await expectRecordedView();

    // A shell step output and a check log are read by byte paging at their new paths.
    expect(existsSync(join(runFolder(root(), KEY), 'logs', 'setup-output-log.txt'))).toBe(true);
    expect(await log('setup/log', '?size=6')).toEqual({ status: 200, text: 'ready\n', length: 17 });
    expect(await log('checks/log', '?attempt=att-1&command=0')).toMatchObject({
      status: 200,
      text: 'npm test\nfield is not 2\n',
    });

    // Logs and the agent home are in the run's folder.
    expect(readFileSync(join(runFolder(root(), KEY), 'logs', 'pipeline-1-job-0-log.txt'), 'utf8')).toBe('job\n');
    expect(readFileSync(join(runFolder(root(), KEY), 'agent-state', 'plan', 'chat.db'), 'utf8')).toBe('chat\n');

    // Past retention and no row: gone. Within retention: stored and removed. Others: untouched.
    for (const gone of [
      `${KEY}-plan-session.json`,
      `${KEY}-research-launches.txt`,
      `${KEY}-research-att-1-output.txt`,
      `${KEY}-code-review-code-att-1-output.txt`,
      `${KEY}-setup-output.txt`,
      `${KEY}-checks-att-1-command-0-log.txt`,
      'turn-7-backlog-plan-output.txt',
      `${OLD}-plan-session.json`,
      `${OLD}-implement-att-1-output.txt`,
      `${OLD}-setup-output.txt`,
      `run-logs/${OLD}`,
      `agent-state/${OLD}`,
      'PROJ-1-plan-session.json',
      'PROJ-1-implement-att-1-output.txt',
    ]) {
      expect([gone, existsSync(data(gone))]).toEqual([gone, false]);
    }
    expect(existsSync(runFolder(root(), OLD))).toBe(false);
    expect(readFileSync(data('uploads/kept.txt'), 'utf8')).toBe('upload\n');
    expect(await flow.app.app.get(RetentionSetting).days()).toBe(7);

    await flow.person('resume');
    expect(notes.resumed.find((launch) => launch.step === 'research')?.chat).toBe('legacy-chat');
  });

  it('changes nothing at a second start', async () => {
    await seedOldInstallation();
    await flow.restart();
    legacyFile(flow.app, `${KEY}-plan-launches.txt`, '1\n');
    const before = dataFiles(root());
    const runId = (await flow.app.app.get(RunRepository).findRun(KEY))!.id;
    const events = await flow.app.app.get(StepEventLog).page(runId, {});
    await flow.restart();
    expect(dataFiles(root())).toEqual(before);
    expect((await flow.app.app.get(AgentStepRepository).launchesOf(KEY)).get('plan') ?? 0).toBe(0);
    expect((await flow.app.app.get(StepEventLog).page(runId, {})).events).toEqual(events.events);
  });

  it('finishes after a crash that stored the rows and removed only some files, and loses nothing', async () => {
    await seedOldInstallation();
    const files = await flow.app.app.get(LegacyFiles).list();
    await flow.app.app.get(StateImport).run(files);
    await flow.app.app.get(OutputImport).run(files, 7, flow.app.clock.now());
    // The crash came while files were being removed: one is gone, the marker is not set.
    rmSync(data(`${KEY}-plan-session.json`));
    await flow.restart();

    expect((await flow.app.app.get(AgentStepRepository).session(KEY, 'plan'))?.chatId).toBe('legacy-chat');
    await expectRecordedView();
    expect(existsSync(data(`${KEY}-research-att-1-output.txt`))).toBe(false);
    expect(existsSync(data(`${OLD}-implement-att-1-output.txt`))).toBe(false);
  });
});
