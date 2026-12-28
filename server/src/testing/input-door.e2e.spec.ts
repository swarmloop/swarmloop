import 'reflect-metadata';
import { mkdirSync } from 'fs';
import { join } from 'path';
import type { Socket } from 'socket.io-client';
import { PersonalTokens } from '../auth/tokens/personal-tokens.service';
import { BacklogRepository } from '../history/backlog/backlog.repository';
import { BacklogScheduler } from '../pipeline/backlog/scheduling/scheduler';
import { BacklogActions } from '../pipeline/backlog/actions/actions';
import { fakeBatchTimer, newSocket } from './live-clients.spec-helpers';
import {
  FULL_CHANGE,
  FULL_TASK,
  overviewRequest,
  postWithoutBody,
  runCommandRequest,
  runEventsRequest,
  runsListRequest,
  statsRequest,
  statsRunsRequest,
  stepLogRequest,
  transcriptRequest,
  type DashboardRequest,
} from './input-door.spec-helpers';
import { createTestApp, type TestApp } from './test-app';

const BACKLOG = 'shop';
const DOOR_WORDS = /\\"[^"]+\\" (is not allowed|must be|is required|is not allowed to be empty)/;
const JSON_HEADERS = { 'content-type': 'application/json' };

describe('the input door, with the whole application', () => {
  let app: TestApp;
  const sockets: Socket[] = [];

  beforeEach(async () => {
    fakeBatchTimer();
    app = await createTestApp({ socket: true, env: { CHECKOUTS_ROOT: '.' } });
    // A checkout is a folder with a .git; the door cases never run git in it.
    mkdirSync(join(app.root, 'demo', '.git'), { recursive: true });
    await app.app.get(BacklogActions).createBacklog('test-admin', {
      name: BACKLOG,
      repositories: ['demo'],
      mergeMode: 'green',
    });
  });

  afterEach(async () => {
    for (const socket of sockets.splice(0)) socket.close();
    await app.close();
  });

  async function send(path: string, method: string, body?: unknown, headers: object = app.auth): Promise<Response> {
    return fetch(`${app.url}${path}`, {
      method,
      headers: { ...JSON_HEADERS, ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  async function refusal(response: Response): Promise<string> {
    expect(response.status).toBe(400);
    return JSON.stringify(((await response.json()) as { message: unknown }).message);
  }

  const taskCount = async () => {
    const records = app.app.get(BacklogRepository);
    return (await records.tasks((await records.findBacklog(BACKLOG))!.id as number)).length;
  };

  describe('refusals', () => {
    it('refuses a task whose proof is a string, stores nothing and leaves the next pass working', async () => {
      const task = { ...FULL_TASK, proof: '' };

      expect(await refusal(await send(`/backlogs/${BACKLOG}/tasks`, 'POST', [task]))).toContain('proof');

      expect(await taskCount()).toBe(0);
      await expect(app.app.get(BacklogScheduler).tick()).resolves.toBeUndefined();
    });

    it('refuses a missing required field and an unknown field on a backlog route', async () => {
      const { title: _title, ...missing } = FULL_TASK;

      expect(await refusal(await send(`/backlogs/${BACKLOG}/tasks`, 'POST', [missing]))).toContain('title');
      expect(
        await refusal(await send(`/backlogs/${BACKLOG}/tasks`, 'POST', [{ ...FULL_TASK, color: 'red' }])),
      ).toContain('color');
      expect(await taskCount()).toBe(0);
    });

    it('refuses a missing required field and an unknown field on run routes', async () => {
      expect(await refusal(await send('/runs/ticket-keys', 'POST', { key: 'PROJ-1' }))).toContain('prompt');
      expect(await refusal(await send('/runs/PROJ-1/answers', 'POST', { answers: [], color: 'red' }))).toContain(
        'color',
      );
    });

    it('refuses a missing required field and an unknown field on an auth route', async () => {
      const session = await app.sessionCookie('ann');
      const tokens = app.app.get(PersonalTokens);

      expect(await refusal(await send('/tokens', 'POST', { expiresInDays: null }, session))).toContain('name');
      expect(await refusal(await send('/tokens', 'POST', { name: 'laptop', color: 'red' }, session))).toContain(
        'color',
      );
      expect(await tokens.list('ann')).toEqual([]);
    });

    it('refuses a request without a body on a backlog, a run and an auth route', async () => {
      const session = await app.sessionCookie('ann');
      const tokens = app.app.get(PersonalTokens);
      const bare = async (path: string, headers: Record<string, string>) => {
        const response = await postWithoutBody(app.url, path, headers);
        expect(response.status).toBe(400);
        return response.message;
      };

      expect(await bare(`/backlogs/${BACKLOG}/tasks`, app.auth)).toContain('\\"value\\" is required');
      expect(await bare('/runs/PROJ-1/answers', app.auth)).toContain('\\"value\\" is required');
      expect(await bare('/tokens', session)).toContain('\\"value\\" is required');
      expect(await taskCount()).toBe(0);
      expect(await tokens.list('ann')).toEqual([]);
    });

    it('answers a socket overview message whose tz is a string with an exception that names tz', async () => {
      const socket = await newSocket(app, sockets);
      const refused = new Promise<{ status: number; message: string }>((resolve) => socket.once('exception', resolve));
      await new Promise<void>((resolve, reject) => {
        socket.once('connect', () => resolve());
        socket.once('connect_error', reject);
        socket.connect();
      });

      socket.emit('overview', { tz: 'later' });

      const exception = await refused;
      expect(exception.status).toBe(400);
      expect(exception.message).toContain('tz');
    });

    it('answers a socket watch message with a bad query with an exception to its sender, for each watched read', async () => {
      const socket = await newSocket(app, sockets);
      await new Promise<void>((resolve, reject) => {
        socket.once('connect', () => resolve());
        socket.once('connect_error', reject);
        socket.connect();
      });
      for (const [name, query] of [
        ['step', [{ key: 'run-1' }]],
        ['step', { key: 'run-1', step: 'plan' }],
        ['step', [{ key: 'run-1', step: '__proto__' }]],
        ['step', [{ key: 'run-1', step: 'nope' }]],
        ['figures', { tz: 'later' }],
        ['figures', { tz: 100_000 }],
        ['runs', [{ part: 3 }]],
      ] as const) {
        const refused = new Promise<{ status: number; message: string }>((resolve) =>
          socket.once('exception', resolve),
        );
        socket.emit(name, query);
        expect((await refused).status).toBe(400);
      }
    });
  });

  describe('what the dashboard sends', () => {
    async function passes({ path, init }: DashboardRequest): Promise<void> {
      const response = await fetch(`${app.url}${path}`, {
        ...init,
        headers: { ...(init?.body ? JSON_HEADERS : {}), ...app.auth },
      });
      const text = await response.text();
      // A handler may still refuse a value that is no run's (a cursor no list gave); the door's words are Joi's.
      expect(response.status === 400 && DOOR_WORDS.test(text) ? text : null).toBeNull();
    }

    it.each([
      [
        'every filter',
        {
          part: 'all',
          q: 'fix',
          cursor: 'c1',
          backlog: BACKLOG,
          outcome: 'merged',
          ended: { from: '2026-01-01', to: '2026-02-01' },
        },
      ],
      ['no filter', { part: 'active', q: '' }],
      ['an open ended range', { part: 'done', q: '', ended: { from: '2026-01-01' } }],
    ])('the runs list with %s', async (_name, query) => passes(runsListRequest(query)));

    it.each([
      ['a step', runEventsRequest('PROJ-1', 'plan', 0)],
      ['every step', runEventsRequest('PROJ-1', null, 12)],
    ])('the run events of %s', async (_name, request) => passes(request));

    it.each([
      ['every parameter', stepLogRequest('PROJ-1', 'implement', 'a1', { before: 100, size: 50, command: 2 })],
      ['no parameter', stepLogRequest('PROJ-1', 'implement', undefined, {})],
      ['a count of zero', stepLogRequest('PROJ-1', 'implement', undefined, { before: 0 })],
    ])('the step log with %s', async (_name, request) => passes(request));

    it.each([
      ['every parameter', transcriptRequest('PROJ-1', 'implement', { attempt: 'a1', before: 9, after: 2, limit: 50 })],
      ['no parameter', transcriptRequest('PROJ-1', 'implement', {})],
    ])('the step transcript with %s', async (_name, request) => passes(request));

    it('never builds an empty count, which the door refuses', async () => {
      const built = [
        stepLogRequest('PROJ-1', 'implement', undefined, {}),
        transcriptRequest('PROJ-1', 'implement', { attempt: undefined, before: undefined }),
        runEventsRequest('PROJ-1', null, 0),
      ];

      built.forEach(({ path }) => expect(path).not.toMatch(/=(&|$)/));
      expect(
        await refusal(await fetch(`${app.url}/runs/PROJ-1/steps/implement/log?before=`, { headers: app.auth })),
      ).toContain('before');
    });

    it('the overview and the stats', async () => {
      await passes(overviewRequest(-120));
      await passes(overviewRequest(0));
      await passes(statsRequest('30d', 60));
      await passes(statsRequest('all', 0));
      await passes(statsRunsRequest('7d', 0));
    });

    it('stop, resume and rebase without a body', async () => {
      for (const command of ['stop', 'resume', 'rebase'] as const) await passes(runCommandRequest('PROJ-1', command));
    });

    it('the add-task and change-task bodies with every contract field', async () => {
      const added = await send(`/backlogs/${BACKLOG}/tasks`, 'POST', [FULL_TASK]);
      expect(added.status).toBeLessThan(400);

      const changed = await send(`/backlogs/${BACKLOG}/tasks/${FULL_TASK.id}`, 'PATCH', FULL_CHANGE);
      expect(changed.status).toBeLessThan(400);
    });
  });
});
