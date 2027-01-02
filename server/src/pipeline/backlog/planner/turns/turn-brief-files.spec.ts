import { Logger } from '@nestjs/common';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { AppConfig } from '../../../../config/env/env';
import { testEnv } from '../../../../config/env/env.spec-helpers';
import { sessionHome } from '../../../../history/accounts/session-group';
import type { BacklogChatRepository } from '../../../../history/backlog/chat.repository';
import type { BacklogRepository, BacklogTaskRecord } from '../../../../history/backlog/backlog.repository';
import type { TaskWriteListener } from '../../../../history/backlog/task-writes';
import type { DecisionRecord } from '../../../../history/backlog/writers';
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

function setup(oldDecisions: DecisionRecord[] = [], messages: unknown[] = [], failing = false) {
  const root = mkdtempSync(join(tmpdir(), 'swarmloop-turn-brief-'));
  let listener: TaskWriteListener | null = null;
  const backlogs = {
    registerListener: (next: TaskWriteListener) => (listener = next),
    oldDecisions: async () => oldDecisions,
  } as unknown as BacklogRepository;
  const chat = {
    milestonePersonMessages: async () => {
      if (failing) throw new Error('the read failed');
      return messages;
    },
  } as unknown as BacklogChatRepository;
  const files = new TurnBriefFiles(backlogs, chat, new AppConfig(testEnv({ SWARMLOOP_ROOT: root })));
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

  it('appends each ended line with its id, its text and why it ended, and keeps the file mode', async () => {
    const { files, dir } = setup();

    await files.decisionsEnded([
      { id: 4, backlogId: 3, text: 'first', who: 'owner', createdAt: 't1', endReason: 'replaced by #5' },
    ]);
    await files.decisionsEnded([
      { id: 6, backlogId: 3, text: 'second', who: 'owner', createdAt: 't2', endReason: 'M2 is accepted' },
    ]);

    expect(readFileSync(join(dir, 'ended-decisions.md'), 'utf8')).toBe(
      '- #4: first (ended: replaced by #5)\n- #6: second (ended: M2 is accepted)\n',
    );
    expect(statSync(join(dir, 'ended-decisions.md')).mode & 0o777).toBe(0o644);
  });

  it('writes the old lines still open once, and keeps the file once it is there', async () => {
    const old = [{ id: 2, backlogId: 3, text: 'old rule', who: 'owner', createdAt: 't0' }];
    const { files, dir } = setup(old);

    await files.writeOldDecisions(3, 1);
    expect(readFileSync(join(dir, 'old-decisions.md'), 'utf8')).toBe('- #2: old rule (owner, t0)\n');
    expect(statSync(join(dir, 'old-decisions.md')).mode & 0o777).toBe(0o644);

    writeFileSync(join(dir, 'old-decisions.md'), 'kept as it is');
    await files.writeOldDecisions(3, 1);
    expect(readFileSync(join(dir, 'old-decisions.md'), 'utf8')).toBe('kept as it is');
  });

  it('writes no old-lines file when no old line is open', async () => {
    const { files, dir } = setup([{ id: 2, backlogId: 3, text: 'old rule', who: 'owner', createdAt: 't0' }]);

    await files.writeOldDecisions(3, 0);

    expect(existsSync(join(dir, 'old-decisions.md'))).toBe(false);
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

  it("writes the person's messages of a milestone whole, and says so when there are none", async () => {
    const long = 'a whole request '.repeat(100);
    const { files, dir } = setup(
      [],
      [
        { id: 4, author: 'person', createdAt: 't1', text: long, attachments: [] },
        { id: 9, author: 'person', createdAt: 't2', text: 'and one more', attachments: [] },
      ],
    );

    await files.writeMilestoneMessages(3, 2);
    expect(readFileSync(join(dir, 'milestone-2-messages.md'), 'utf8')).toBe(
      `#4 person (t1): ${long}\n\n#9 person (t2): and one more\n`,
    );
    expect(statSync(join(dir, 'milestone-2-messages.md')).mode & 0o777).toBe(0o644);

    const empty = setup();
    await empty.files.writeMilestoneMessages(3, 2);
    expect(readFileSync(join(empty.dir, 'milestone-2-messages.md'), 'utf8')).toContain('no message');
  });

  it('fails the write of the milestone messages when the read fails, and still runs the next write', async () => {
    const { files, dir } = setup([], [], true);

    await expect(files.writeMilestoneMessages(3, 2)).rejects.toThrow('the read failed');
    await files.taskSaved(null, task('idea'));

    expect(readFileSync(join(dir, 'tasks', 'idea.md'), 'utf8')).toBe('Brief of idea');
  });
});
