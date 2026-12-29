import { beforeEach, describe, expect, it, vi } from 'vitest';
import { backlogFiguresView } from '../../test/fixtures/backlog-figures-fixtures';
import { backlogChatView, backlogView, itemsPart } from '../../test/fixtures/backlog-fixtures';
import { api } from '../api';
import { backlogPath } from './backlog-path';
import {
  addBacklogRepository,
  addBacklogTasks,
  changeBacklogTask,
  createBacklog,
  deleteBacklog,
  deleteBacklogTask,
  getBacklog,
  getBacklogChat,
  getBacklogDecisions,
  getBacklogFigures,
  getBacklogSubtasks,
  getBacklogTask,
  getBacklogTaskNames,
  getRepositoryMain,
  listBacklogs,
  mergeBacklogTask,
  moveBacklogMilestone,
  pauseBacklog,
  resumeBacklogTurn,
  runBacklog,
  runBacklogTaskNow,
  runMilestone,
  sendBacklogMessage,
  setRepositoryAccess,
  skipBacklogTask,
  unpauseBacklog,
} from './backlog-endpoints';

vi.mock('../api', () => ({ api: vi.fn() }));

beforeEach(() => {
  vi.mocked(api).mockReset();
});

const calls = () => vi.mocked(api).mock.calls;

describe('backlog endpoints', () => {
  it('reads with GET, with the milestone word and the task names, and encodes the names', async () => {
    await listBacklogs();
    await getBacklog('a b/c', null);
    await getBacklog('a b/c', 3);
    await getBacklog('a b/c', 'items');
    await getBacklog('a b/c', 'all');
    await getBacklogTaskNames('a b');
    await getBacklogChat('a b/c');
    await getBacklogTask('a b', 'x/y');
    await getBacklogDecisions('a b');
    await getBacklogSubtasks('a b', 'x/y');
    await getRepositoryMain('own/repo');
    expect(calls()).toEqual([
      ['/backlogs'],
      ['/backlogs/a%20b%2Fc'],
      ['/backlogs/a%20b%2Fc?milestone=3'],
      ['/backlogs/a%20b%2Fc?milestone=items'],
      ['/backlogs/a%20b%2Fc?milestone=all'],
      ['/backlogs/a%20b/task-names'],
      ['/backlogs/a%20b%2Fc/messages'],
      ['/backlogs/a%20b/tasks/x%2Fy'],
      ['/backlogs/a%20b/decisions'],
      ['/backlogs/a%20b/tasks/x%2Fy/subtasks'],
      ['/repositories/own%2Frepo/main'],
    ]);
  });

  it('returns the answer of the route, and a write answers with the part it changed', async () => {
    const part = itemsPart({ lastDecisionId: 2 });
    vi.mocked(api).mockResolvedValueOnce(part);
    expect(await pauseBacklog('swarmloop')).toBe(part);
    vi.mocked(api).mockResolvedValueOnce(backlogView()).mockResolvedValueOnce(backlogChatView());
    const view = await getBacklog('swarmloop', 'all');
    expect(view.requirements.filter((item) => item.status === 'closed')).toHaveLength(4);
    expect(view.requirements).toHaveLength(7);
    expect((await getBacklogChat('swarmloop')).messages).toHaveLength(1);
  });

  it('reads the figures of every backlog with the time zone and returns the answer', async () => {
    vi.mocked(api).mockResolvedValueOnce(backlogFiguresView());
    const view = await getBacklogFigures(-60);
    expect(calls()).toEqual([['/backlog-figures?tz=-60']]);
    expect(view.backlogs.map(({ group }) => group)).toEqual(['working', 'not-started', 'done']);
  });

  it('posts the actions with their bodies', async () => {
    const body = { name: 'shop', repositories: ['a'], mergeMode: 'ok' as const };
    await createBacklog(body);
    await resumeBacklogTurn('a b');
    await runMilestone('a b', 3);
    await runBacklog('a b');
    await pauseBacklog('a b');
    await addBacklogRepository('a b', { repository: 'o/r' });
    await addBacklogTasks('a b', [{ id: 'one', title: 'One', description: 'd' }]);
    await skipBacklogTask('a b', 'x/y');
    await mergeBacklogTask('a b', 'x/y');
    await runBacklogTaskNow('a b', 'x/y');
    expect(calls()).toEqual([
      ['/backlogs', { method: 'POST', body: JSON.stringify(body) }],
      ['/backlogs/a%20b/turns/resume', { method: 'POST' }],
      ['/backlogs/a%20b/milestones/3/run', { method: 'POST' }],
      ['/backlogs/a%20b/run', { method: 'POST' }],
      ['/backlogs/a%20b/pause', { method: 'POST' }],
      ['/backlogs/a%20b/repositories', { method: 'POST', body: JSON.stringify({ repository: 'o/r' }) }],
      [
        '/backlogs/a%20b/tasks',
        { method: 'POST', body: JSON.stringify([{ id: 'one', title: 'One', description: 'd' }]) },
      ],
      ['/backlogs/a%20b/tasks/x%2Fy/skip', { method: 'POST' }],
      ['/backlogs/a%20b/tasks/x%2Fy/merge', { method: 'POST' }],
      ['/backlogs/a%20b/tasks/x%2Fy/run', { method: 'POST' }],
    ]);
  });

  it('sets the access of a repository with a PUT to its encoded path and the body', async () => {
    await setRepositoryAccess('a b/c', { repository: 'o/r', readOnly: true });
    expect(calls()).toEqual([
      [
        '/backlogs/a%20b%2Fc/repository-access',
        { method: 'PUT', body: JSON.stringify({ repository: 'o/r', readOnly: true }) },
      ],
    ]);
  });

  it('changes, deletes and unpauses with their methods', async () => {
    await changeBacklogTask('a b', 'x/y', { title: 'New' });
    await deleteBacklog('a b');
    await deleteBacklogTask('a b', 'x/y');
    await unpauseBacklog('a b');
    expect(calls()).toEqual([
      ['/backlogs/a%20b/tasks/x%2Fy', { method: 'PATCH', body: JSON.stringify({ title: 'New' }) }],
      ['/backlogs/a%20b', { method: 'DELETE' }],
      ['/backlogs/a%20b/tasks/x%2Fy', { method: 'DELETE' }],
      ['/backlogs/a%20b/pause', { method: 'DELETE' }],
    ]);
  });

  it('sends the position of a task and moves a milestone behind another or first', async () => {
    await changeBacklogTask('a b', 'one', { position: 2, milestone: 3 });
    await moveBacklogMilestone('a b', 4, 2);
    await moveBacklogMilestone('a b', 4, null);
    expect(calls()).toEqual([
      ['/backlogs/a%20b/tasks/one', { method: 'PATCH', body: JSON.stringify({ position: 2, milestone: 3 }) }],
      ['/backlogs/a%20b/milestones/4', { method: 'PATCH', body: JSON.stringify({ after: 2 }) }],
      ['/backlogs/a%20b/milestones/4', { method: 'PATCH', body: JSON.stringify({ after: null }) }],
    ]);
  });

  it('sends the attachment ids of a task when it is added and when it is changed', async () => {
    await addBacklogTasks('a b', [{ id: 'one', title: 'One', description: 'd', attachments: ['u1', 'u2'] }]);
    await changeBacklogTask('a b', 'one', { attachments: ['u2'] });
    expect(calls()).toEqual([
      [
        '/backlogs/a%20b/tasks',
        {
          method: 'POST',
          body: JSON.stringify([{ id: 'one', title: 'One', description: 'd', attachments: ['u1', 'u2'] }]),
        },
      ],
      ['/backlogs/a%20b/tasks/one', { method: 'PATCH', body: JSON.stringify({ attachments: ['u2'] }) }],
    ]);
  });

  it('sends a message with its attachment ids and the idempotency key', async () => {
    await sendBacklogMessage('a b', 'hi', ['u1'], 'k1');
    await sendBacklogMessage('a b', 'plain', [], 'k2');
    expect(calls()).toEqual([
      [
        '/backlogs/a%20b/messages',
        {
          method: 'POST',
          body: JSON.stringify({ text: 'hi', attachments: ['u1'] }),
          headers: { 'Idempotency-Key': 'k1' },
        },
      ],
      [
        '/backlogs/a%20b/messages',
        { method: 'POST', body: JSON.stringify({ text: 'plain' }), headers: { 'Idempotency-Key': 'k2' } },
      ],
    ]);
  });

  it('builds the page path with the name encoded', () => {
    expect(backlogPath('a b/c')).toBe('/backlogs/a%20b%2Fc');
  });
});
