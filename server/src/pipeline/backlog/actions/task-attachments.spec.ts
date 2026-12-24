import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import type { BacklogRepository, BacklogTaskRecord } from '../../../history/backlog/backlog.repository';
import { AppConfig } from '../../../config/env/env';
import { testEnv } from '../../../config/env/env.spec-helpers';
import { FakeClock } from '../../../core/fake-clock.spec-helpers';
import { AttachmentStore } from '../../../history/files/attachment-store';
import type { RunRepository } from '../../../history/runs/run.repository';
import { TaskAttachments } from './task-attachments';

/** The runs of the claims: `run-1` is the run of a task of backlog 1, `run-2` the run of a task of another backlog, and `part-1` a run below `run-1`. */
const RUNS = [
  { id: 1, key: 'run-1', parentRunId: null },
  { id: 2, key: 'run-2', parentRunId: null },
  { id: 3, key: 'part-1', parentRunId: 1 },
];

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'task-attachments-'));
  const config = new AppConfig(testEnv({ SWARMLOOP_ROOT: root }));
  const store = new AttachmentStore(config, new FakeClock());
  const notified: string[] = [];
  const runs = {
    notify: (key: string) => notified.push(key),
    findRun: async (key: string) => RUNS.find((run) => run.key === key) ?? null,
    findById: async (id: number) => RUNS.find((run) => run.id === id) ?? null,
  } as unknown as RunRepository;
  const backlogs = {
    tasks: async (backlogId: number) => (backlogId === 1 ? [{ runKey: 'run-1' }] : []),
  } as unknown as BacklogRepository;
  return { store, notified, attachments: new TaskAttachments(store, runs, backlogs) };
}

const task = (extra: Partial<BacklogTaskRecord> = {}) =>
  ({
    key: 'task-1',
    backlogId: 1,
    attachments: [],
    attachmentsOwner: 'owner-1',
    ...extra,
  }) as unknown as BacklogTaskRecord;

describe('TaskAttachments.claim', () => {
  it('copies a picture of a run into the task folder under `<run key>-<file>` and answers its ref with the real size', async () => {
    const { store, notified, attachments } = setup();
    await store.write('run-1', 'drawn-home-20x10-light.png', 'pixels');
    const refs = await attachments.claim(task(), ['run-1:drawn-home-20x10-light.png']);
    expect(refs).toEqual([
      { id: 'run-1-drawn-home-20x10-light.png', name: 'run-1-drawn-home-20x10-light.png', size: 6 },
    ]);
    expect(store.names('owner-1')).toEqual(['run-1-drawn-home-20x10-light.png']);
    expect(store.names('run-1')).toEqual(['drawn-home-20x10-light.png']);
    expect(notified).toEqual(['task-1']);
  });

  it('refuses a picture of a run or a file that does not exist, and an unsafe run key, and copies nothing', async () => {
    const { store, attachments } = setup();
    await store.write('run-1', 'a.png', 'x');
    for (const id of ['run-1:gone.png', 'run-2:a.png', '../x:a.png', 'run-1:../a.png', 'run-1:sub/a.png']) {
      await expect(attachments.claim(task(), [id])).rejects.toThrow(`the file ${id} is not known. Send it again.`);
    }
    expect(store.names('owner-1')).toEqual([]);
  });

  it('refuses a picture of a run of another backlog even when the file is there, and copies nothing', async () => {
    const { store, attachments } = setup();
    await store.write('run-2', 'a.png', 'x');
    await expect(attachments.claim(task(), ['run-2:a.png'])).rejects.toThrow(
      'the file run-2:a.png is not known. Send it again.',
    );
    expect(store.names('owner-1')).toEqual([]);
  });

  it('copies a picture of a run below a task run of the backlog', async () => {
    const { store, attachments } = setup();
    await store.write('part-1', 'a.png', 'x');
    expect(await attachments.claim(task(), ['part-1:a.png'])).toEqual([
      { id: 'part-1-a.png', name: 'part-1-a.png', size: 1 },
    ]);
  });

  it('refuses the whole claim when one picture is missing, and leaves no copy of the pictures before it', async () => {
    const { store, attachments } = setup();
    await store.write('run-1', 'a.png', 'x');
    await expect(attachments.claim(task(), ['run-1:a.png', 'run-1:gone.png'])).rejects.toThrow(
      'the file run-1:gone.png is not known. Send it again.',
    );
    expect(store.names('owner-1')).toEqual([]);
  });

  it('keeps an id the task already holds as it is, and does not copy it again', async () => {
    const { store, attachments } = setup();
    await store.write('run-1', 'a.png', 'x');
    const held = { id: 'run-1-a.png', name: 'run-1-a.png', size: 1 };
    expect(await attachments.claim(task({ attachments: [held] }), ['run-1:a.png'])).toEqual([held]);
    expect(store.names('owner-1')).toEqual([]);
  });

  it('claims an upload id as before and keeps the order of the given ids', async () => {
    const { store, attachments } = setup();
    await store.write('run-1', 'a.png', 'x');
    const upload = await store.stage('b.txt', Buffer.from('bb'));
    const refs = await attachments.claim(task(), [upload.id, 'run-1:a.png']);
    expect(refs).toEqual([upload, { id: 'run-1-a.png', name: 'run-1-a.png', size: 1 }]);
    expect(store.names('owner-1')).toEqual(['b.txt', 'run-1-a.png']);
  });
});
