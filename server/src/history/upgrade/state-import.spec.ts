import { repositoryDatabase } from '../repository.spec-helpers';
import { AgentStepRepository } from '../visits/agent-step.repository';
import { StateImport } from './state-import';
import { legacyFile, listedFile, seedFinishedRun } from './upgrade.spec-helpers';

const SESSION = {
  chatId: 'chat-1',
  runtime: 'claude',
  model: 'opus',
  resumed: true,
  completed: false,
  killReason: 'time limit',
  resultName: 'plan',
};

/** A session file written before the column went: it still holds the spend of the chat, which is not imported. */
const FILE = JSON.stringify({ ...SESSION, usd: 1.5 });

describe('StateImport', () => {
  let db: Awaited<ReturnType<typeof repositoryDatabase>>;
  let steps: AgentStepRepository;
  let upgrade: StateImport;

  beforeEach(async () => {
    db = await repositoryDatabase();
    steps = db.app.get(AgentStepRepository);
    upgrade = new StateImport(steps);
    await seedFinishedRun(db, 'run-1', 1);
  });

  afterEach(() => db.close());

  const session = (key: string, step: string, body: string, extra: object = {}) =>
    listedFile(legacyFile(db, `${key}-${step}-session.json`, body), { kind: 'session', key, step, ...extra });
  const launches = (key: string, step: string, lines: number) =>
    listedFile(legacyFile(db, `${key}-${step}-launches.txt`, '1\n'.repeat(lines)), { kind: 'launches', key, step });

  it('stores a session on the row of its chat key and session home', async () => {
    const file = session('run-1', 'implement', FILE);
    expect(await upgrade.run([file])).toEqual([file]);
    expect(await steps.session('run-1', 'implement')).toEqual(SESSION);
  });

  it('stores the session of research and plan on the one home they share', async () => {
    await upgrade.run([session('run-1', 'research', FILE)]);
    expect((await steps.session('run-1', 'plan'))?.chatId).toBe('chat-1');
  });

  it('sets the launch count to the lines of the file', async () => {
    const file = launches('run-1', 'implement', 3);
    expect(await upgrade.run([file])).toEqual([file]);
    expect((await steps.launchesOf('run-1')).get('implement') ?? 0).toBe(3);
  });

  it('reads a planner chat, which has no run row', async () => {
    const file = session('backlog-1-planner', 'chat', FILE);
    expect(await upgrade.run([file])).toEqual([file]);
    expect((await steps.session('backlog-1-planner', 'chat'))?.chatId).toBe('chat-1');
  });

  it('reads the run of a past retention too', async () => {
    await seedFinishedRun(db, 'run-old', 400);
    const old = listedFile(legacyFile(db, 'run-old-plan-session.json', FILE), {
      kind: 'session',
      key: 'run-old',
      step: 'plan',
    });
    expect(await upgrade.run([old])).toEqual([old]);
    expect((await steps.session('run-old', 'plan'))?.chatId).toBe('chat-1');
  });

  it('leaves a session file that is not a session where it is, and reads the rest', async () => {
    const bad = session('run-1', 'plan', 'not json');
    const list = session('run-1', 'implement', '[1]');
    const good = launches('run-1', 'plan', 1);
    expect(await upgrade.run([bad, list, good])).toEqual([good]);
    expect(await steps.session('run-1', 'plan')).toBeNull();
  });

  it('does not read the files of a run with no row', async () => {
    const orphan = session('gone', 'plan', FILE, { orphan: true });
    expect(await upgrade.run([orphan])).toEqual([]);
    expect(await steps.session('gone', 'plan')).toBeNull();
  });

  it('changes nothing when it runs again, and keeps a session already stored', async () => {
    const files = [session('run-1', 'plan', FILE), launches('run-1', 'plan', 2)];
    await upgrade.run(files);
    await steps.saveSession('run-1', 'plan', { ...SESSION, chatId: 'chat-2' });
    expect(await upgrade.run(files)).toEqual(files);
    expect((await steps.session('run-1', 'plan'))?.chatId).toBe('chat-2');
    expect((await steps.launchesOf('run-1')).get('plan') ?? 0).toBe(2);
  });
});
