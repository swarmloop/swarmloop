import { repositoryDatabase } from '../repository.spec-helpers';
import { AgentStepRepository, type StoredSession } from './agent-step.repository';

const session: StoredSession = {
  chatId: 'chat-1',
  runtime: 'claude',
  model: 'opus',
  resumed: true,
  completed: false,
  killReason: 'time limit',
  usd: 1.5,
  resultName: 'plan',
};

describe('AgentStepRepository', () => {
  let database: Awaited<ReturnType<typeof repositoryDatabase>>;
  let steps: AgentStepRepository;

  beforeEach(async () => {
    database = await repositoryDatabase();
    steps = database.app.get(AgentStepRepository);
  });

  afterEach(() => database.close());

  it('counts launches per run key and step, from 0', async () => {
    expect(await steps.launches('run-1', 'plan')).toBe(0);
    await steps.countLaunch('run-1', 'plan');
    await steps.countLaunch('run-1', 'plan');
    await steps.countLaunch('run-1', 'implement');
    await steps.countLaunch('run-2', 'plan');
    expect(await steps.launches('run-1', 'plan')).toBe(2);
    expect(await steps.launches('run-1', 'implement')).toBe(1);
    expect(await steps.launches('run-2', 'plan')).toBe(1);
  });

  it('sets a launch count and never lowers one', async () => {
    await steps.setLaunches('run-1', 'plan', 3);
    expect(await steps.launches('run-1', 'plan')).toBe(3);
    await steps.setLaunches('run-1', 'plan', 2);
    expect(await steps.launches('run-1', 'plan')).toBe(3);
    await steps.setLaunches('run-1', 'plan', 5);
    expect(await steps.launches('run-1', 'plan')).toBe(5);
  });

  it('keeps the session of a row when its launch count is set', async () => {
    await steps.saveSession('run-1', 'plan', session);
    await steps.setLaunches('run-1', 'plan', 4);
    expect((await steps.session('run-1', 'plan'))?.chatId).toBe('chat-1');
  });

  it('loses no count when launches are counted at once', async () => {
    await Promise.all(Array.from({ length: 20 }, () => steps.countLaunch('run-1', 'plan')));
    expect(await steps.launches('run-1', 'plan')).toBe(20);
  });

  it('reads a saved session back, and nothing before it is saved', async () => {
    expect(await steps.session('run-1', 'plan')).toBeNull();
    await steps.saveSession('run-1', 'plan', session);
    expect(await steps.session('run-1', 'plan')).toEqual(session);
    await steps.saveSession('run-1', 'plan', {
      ...session,
      chatId: 'chat-2',
      killReason: null,
      usd: null,
      resultName: null,
    });
    expect(await steps.session('run-1', 'plan')).toMatchObject({ chatId: 'chat-2', killReason: null, usd: null });
  });

  it('shares one session row between steps of one home', async () => {
    await steps.saveSession('run-1', 'plan', session);
    expect((await steps.session('run-1', 'plan'))?.chatId).toBe('chat-1');
    expect(await steps.session('run-1', 'implement')).toBeNull();
  });

  it('keeps the launch count when a session is saved or dropped', async () => {
    await steps.countLaunch('run-1', 'plan');
    await steps.saveSession('run-1', 'plan', session);
    expect(await steps.launches('run-1', 'plan')).toBe(1);
    await steps.dropSession('run-1', 'plan');
    expect(await steps.session('run-1', 'plan')).toBeNull();
    expect(await steps.launches('run-1', 'plan')).toBe(1);
    await steps.countLaunch('run-1', 'plan');
    expect(await steps.launches('run-1', 'plan')).toBe(2);
  });
});
