import { Logger } from '@nestjs/common';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { AppConfig } from '../../../../config/env/env';
import { testEnv } from '../../../../config/env/env.spec-helpers';
import { sessionHome } from '../../../../history/accounts/session-group';
import type { BacklogRepository, BacklogTaskRecord } from '../../../../history/backlog/backlog.repository';
import type { TaskWriteListener } from '../../../../history/backlog/task-writes';
import { agentStateDir } from '../../../../sandbox/launch/launch';
import { plannerChatKey } from '../chat-key';
import { TurnBriefFiles } from './turn-brief-files';

function task(slug: string, overrides: Partial<BacklogTaskRecord> = {}): BacklogTaskRecord {
  return {
    key: `${slug}-1`,
    backlogId: 3,
    slug,
    description: `Brief of ${slug}`,
    status: 'pending',
    runKey: null,
    ...overrides,
  } as BacklogTaskRecord;
}

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'swarmloop-turn-brief-'));
  let listener: TaskWriteListener | null = null;
  const backlogs = { registerListener: (next: TaskWriteListener) => (listener = next) } as unknown as BacklogRepository;
  const files = new TurnBriefFiles(backlogs, new AppConfig(testEnv({ SWARMLOOP_ROOT: root })));
  files.onModuleInit();
  const dir = join(agentStateDir(root, plannerChatKey(3), sessionHome('backlog-plan')), 'briefs');
  return { files, dir, listener: () => listener };
}

describe('TurnBriefFiles', () => {
  it('registers itself with the repository when the module starts', () => {
    expect(setup().listener()).toBeInstanceOf(TurnBriefFiles);
  });

  it('writes the file of a task that is added, with the modes the sandbox reads', async () => {
    const { files, dir } = setup();

    await files.taskSaved(null, task('idea'));

    expect(readFileSync(join(dir, 'tasks', 'idea.md'), 'utf8')).toBe('Brief of idea');
    expect(statSync(join(dir, 'tasks')).mode & 0o777).toBe(0o755);
    expect(statSync(join(dir, 'tasks', 'idea.md')).mode & 0o777).toBe(0o644);
  });

  it('rewrites the file when the description changes and leaves it when another field changes', async () => {
    const { files, dir } = setup();
    const file = join(dir, 'tasks', 'idea.md');
    await files.taskSaved(null, task('idea'));

    writeFileSync(file, 'edited by hand');
    await files.taskSaved(task('idea'), task('idea', { title: 'Other' }));
    expect(readFileSync(file, 'utf8')).toBe('edited by hand');

    await files.taskSaved(task('idea'), task('idea', { description: 'New brief' }));
    expect(readFileSync(file, 'utf8')).toBe('New brief');
  });

  it('removes the file of a task that started, settled or was dropped', async () => {
    const { files, dir } = setup();
    for (const slug of ['a', 'b', 'c']) await files.taskSaved(null, task(slug));

    await files.taskSaved(task('a'), task('a', { runKey: 'a-1', status: 'running' }));
    await files.taskSaved(task('b'), task('b', { status: 'merged' }));
    await files.taskDeleted(task('c'));

    for (const slug of ['a', 'b', 'c']) expect(existsSync(join(dir, 'tasks', `${slug}.md`))).toBe(false);
  });

  it('moves the file when the slug changes', async () => {
    const { files, dir } = setup();
    await files.taskSaved(null, task('old'));

    await files.taskSaved(task('old'), task('new'));

    expect(existsSync(join(dir, 'tasks', 'old.md'))).toBe(false);
    expect(readFileSync(join(dir, 'tasks', 'new.md'), 'utf8')).toBe('Brief of new');
  });

  it('appends a decision in place of the none placeholder, then after the first line', async () => {
    const { files, dir } = setup();
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'decisions.md'), 'none\n');

    await files.decisionAdded({ backlogId: 3, text: 'first', who: 'planner', createdAt: 't1' });
    await files.decisionAdded({ backlogId: 3, text: 'second', who: 'owner', createdAt: 't2' });

    expect(readFileSync(join(dir, 'decisions.md'), 'utf8')).toBe('- first (planner, t1)\n- second (owner, t2)\n');
    expect(statSync(join(dir, 'decisions.md')).mode & 0o777).toBe(0o644);
  });

  it('runs the writes of one backlog in the order they were called', async () => {
    const { files, dir } = setup();

    const added = files.taskSaved(null, task('idea'));
    const dropped = files.taskDeleted(task('idea'));
    await Promise.all([added, dropped]);

    expect(existsSync(join(dir, 'tasks', 'idea.md'))).toBe(false);
  });

  it('logs a write that fails and still runs the next one', async () => {
    const { files, dir } = setup();
    const logged = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'tasks'), 'in the way');

    await expect(files.taskSaved(null, task('idea'))).resolves.toBeUndefined();
    rmSync(join(dir, 'tasks'));
    await files.taskSaved(null, task('idea'));

    expect(readFileSync(join(dir, 'tasks', 'idea.md'), 'utf8')).toBe('Brief of idea');
    logged.mockRestore();
  });
});
