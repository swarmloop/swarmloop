import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import { BacklogRepository } from '../backlog/backlog.repository';
import { backlogMessageKey } from '../backlog/message-key';
import { ServerSettingRepository } from '../accounts/server-setting.repository';
import { AttachmentStore } from '../files/attachment-store';
import { attachmentsDir, imagesDir } from '../files/run-paths';
import { writeRunState } from '../run-state';
import { repositoryDatabase } from '../repository.spec-helpers';
import { RunRepository } from '../runs/run.repository';
import { AttachmentsMove } from './attachments-move';
import { seedFinishedRun } from './upgrade.spec-helpers';

describe('AttachmentsMove', () => {
  let db: Awaited<ReturnType<typeof repositoryDatabase>>;

  beforeEach(async () => {
    db = await repositoryDatabase();
  });

  afterEach(() => db.close());

  const state = (key: string, ...parts: string[]) => join(db.root, 'data', 'runs', key, 'agent-state', ...parts);
  const oldFile = (key: string, folder: 'attachments' | 'images', name: string, body = 'x') => {
    mkdirSync(dirname(state(key, folder, name)), { recursive: true });
    writeFileSync(state(key, folder, name), body);
  };
  const move = () => db.app.get(AttachmentsMove).run();
  const settings = () => db.app.get(ServerSettingRepository);

  /** A task: its run row, started unless told otherwise; its files are put in the agent state of its key by the spec. */
  async function seedTask(owner: 'none' | 'key', started = true) {
    const backlogs = db.app.get(BacklogRepository);
    const backlog = await backlogs.saveBacklog({
      name: 'shop',
      owner: 'ada',
      repositories: ['web'],
      mergeMode: 'ok',
      paused: true,
      createdAt: '2026-11-12T10:00:00Z',
    });
    const saved = await backlogs.saveTask({
      key: 'one-1',
      attachmentsOwner: null,
      backlogId: backlog.id as number,
      milestoneId: null,
      slug: 'one',
      title: 'One',
      description: 'Do one',
      repositories: ['web'],
      covers: [],
      depends: [],
      files: ['a.ts'],
      proof: [],
      attachments: [],
      manual: false,
      fixesMain: null,
      tunesChecks: null,
      status: 'pending',
      runKey: null,
      note: '',
      runNow: false,
      mergeOk: false,
      merged: {},
      madeBy: 'planner',
      position: 1,
      createdAt: '2026-11-12T10:00:00Z',
    });
    await db.app.get(RunRepository).change(saved.key, (run) => {
      run.attachmentsOwner = owner === 'key' ? saved.key : null;
      if (started) writeRunState(run, { status: 'running', currentStep: 'research', ownerPid: process.pid });
    });
    return { backlog, key: saved.key };
  }

  it('moves the attachments and images of a run, a task owner and a backlog chat out of the agent state', async () => {
    await seedFinishedRun(db, 'run-1', 1);
    oldFile('run-1', 'attachments', 'a.txt', 'one');
    oldFile('run-1', 'images', 'checks/1/p.png', 'pic');
    const { backlog, key } = await seedTask('none');
    await db.app.get(RunRepository).change(key, (run) => {
      run.attachmentsOwner = 'backlog-task-7';
    });
    oldFile('backlog-task-7', 'attachments', 'owned.txt', 'owned');
    oldFile(backlogMessageKey(backlog.id as number), 'attachments', 'chat.txt', 'chat');

    await move();

    expect(readFileSync(join(attachmentsDir(db.config, 'run-1'), 'a.txt'), 'utf8')).toBe('one');
    expect(readFileSync(join(imagesDir(db.config, 'run-1'), 'checks', '1', 'p.png'), 'utf8')).toBe('pic');
    expect(readFileSync(join(attachmentsDir(db.config, 'backlog-task-7'), 'owned.txt'), 'utf8')).toBe('owned');
    expect(db.app.get(AttachmentStore).names(backlogMessageKey(backlog.id as number))).toEqual(['chat.txt']);
    expect(existsSync(state('run-1', 'attachments'))).toBe(false);
    expect(existsSync(state('run-1', 'images'))).toBe(false);
    expect(existsSync(state('backlog-task-7', 'attachments'))).toBe(false);
    expect(await settings().get('attachmentsMove')).not.toBeNull();
  });

  it.each(['none', 'key'] as const)(
    'gives a started task whose files are under its run key (owner %s) an owner holding copies, and its run keeps them',
    async (shape) => {
      const { key } = await seedTask(shape);
      oldFile(key, 'attachments', 'mockup.png', 'png');

      await move();

      const owner = (await db.app.get(RunRepository).findRun(key))?.attachmentsOwner as string;
      expect(owner).toMatch(/^backlog\.\d+\.task\./);
      const store = db.app.get(AttachmentStore);
      expect(store.names(owner)).toEqual(['mockup.png']);
      expect(store.names(key)).toEqual(['mockup.png']);
      expect(readFileSync(join(attachmentsDir(db.config, owner), 'mockup.png'), 'utf8')).toBe('png');
    },
  );

  it('gives a task that has not started an owner holding its files alone, so a later removal reaches the run', async () => {
    const { key } = await seedTask('key', false);
    oldFile(key, 'attachments', 'mockup.png', 'png');

    await move();

    const owner = (await db.app.get(RunRepository).findRun(key))?.attachmentsOwner as string;
    expect(owner).toMatch(/^backlog\.\d+\.task\./);
    expect(db.app.get(AttachmentStore).names(owner)).toEqual(['mockup.png']);
    expect(db.app.get(AttachmentStore).names(key)).toEqual([]);
  });

  it('gives a task that has not started and has no file an owner, which holds a file it takes later', async () => {
    const { key } = await seedTask('key', false);

    await move();

    const owner = (await db.app.get(RunRepository).findRun(key))?.attachmentsOwner as string;
    expect(owner).toMatch(/^backlog\.\d+\.task\./);
    const store = db.app.get(AttachmentStore);
    const staged = await store.stage('later.png', Buffer.from('png'));
    await store.claim(owner, [staged.id]);
    expect(store.names(owner)).toEqual(['later.png']);
    expect(store.names(key)).toEqual([]);
  });

  it('leaves a started task whose files are gone with no owner', async () => {
    const { key } = await seedTask('none');

    await move();

    expect((await db.app.get(RunRepository).findRun(key))?.attachmentsOwner).toBeNull();
    expect(await settings().get('attachmentsMove')).not.toBeNull();
  });

  it('finishes a half-done pass: an entry the new place has stays, and a second pass changes nothing', async () => {
    const { key } = await seedTask('none');
    oldFile(key, 'attachments', 'mockup.png', 'png');
    oldFile(key, 'images', 'p.png', 'old p');
    oldFile(key, 'images', 'q.png', 'old q');
    mkdirSync(imagesDir(db.config, key), { recursive: true });
    writeFileSync(join(imagesDir(db.config, key), 'q.png'), 'moved q');

    await move();
    const owner = (await db.app.get(RunRepository).findRun(key))?.attachmentsOwner;

    expect(readdirSync(imagesDir(db.config, key)).sort()).toEqual(['p.png', 'q.png']);
    expect(readFileSync(join(imagesDir(db.config, key), 'q.png'), 'utf8')).toBe('moved q');
    expect(existsSync(state(key, 'images'))).toBe(false);

    await settings().set('attachmentsMove', null);
    await move();

    expect((await db.app.get(RunRepository).findRun(key))?.attachmentsOwner).toBe(owner);
    expect(readdirSync(imagesDir(db.config, key)).sort()).toEqual(['p.png', 'q.png']);
    expect(db.app.get(AttachmentStore).names(owner as string)).toEqual(['mockup.png']);
  });

  it('leaves the setting unset when a move fails, so the next start tries again', async () => {
    await seedFinishedRun(db, 'run-1', 1);
    oldFile('run-1', 'attachments', 'a.txt');
    jest.spyOn(db.app.get(AttachmentStore), 'copyPresent').mockRejectedValue(new Error('disk full'));
    const { key } = await seedTask('none');
    oldFile(key, 'attachments', 'mockup.png');

    await move();

    expect(await settings().get('attachmentsMove')).toBeNull();
    expect((await db.app.get(RunRepository).findRun(key))?.attachmentsOwner).toBeNull();
    jest.restoreAllMocks();
    await move();
    expect(await settings().get('attachmentsMove')).not.toBeNull();
    expect((await db.app.get(RunRepository).findRun(key))?.attachmentsOwner).toMatch(/^backlog\./);
  });
});
