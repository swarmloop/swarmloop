import { describe, expect, it } from 'vitest';
import type { StepEventBody } from '@contract/steps/step-events';
import { commandEvents, stepEvent } from '../../../../test/fixtures/step-events';
import { outputRows, type OutputRow } from './action-rows';
import { groupByAttempt } from './model';

const launch = { runtime: 'claude', model: 'opus', tools: 'write' as const, chatId: null, resumed: false };

const tool = (
  seq: number,
  name: string,
  target: string,
  extra: Partial<Extract<StepEventBody, { kind: 'agent.tool' }>> = {},
) =>
  stepEvent(seq, {
    kind: 'agent.tool',
    tool: name,
    target,
    status: 'ok',
    durationMs: 1000,
    resultLine: '',
    ...extra,
  });

const rowsOf = (...events: Parameters<typeof groupByAttempt>[0]): OutputRow[] =>
  groupByAttempt(events).flatMap((group) => outputRows(group.items));

describe('outputRows', () => {
  it('makes a row of each kind of action with its command or file, its time and its result', () => {
    const rows = rowsOf(
      stepEvent(1, { kind: 'agent.launched', ...launch }),
      tool(2, 'Edit', 'src/a.ts', { resultLine: 'edited +6 −2' }),
      ...commandEvents(3, 's', { executable: 'make', args: ['test'], exitCode: 2 }),
      tool(5, 'Grep', 'needle', { status: 'failed', durationMs: 2000 }),
    );

    expect(rows.map((row) => row.row)).toEqual(['card', 'action', 'action', 'action']);
    expect(rows.slice(1)).toMatchObject([
      { action: 'edit', line: 'src/a.ts', durationMs: 1000, state: 'ok', change: { added: 6, removed: 2 } },
      { action: 'run', line: 'make test', durationMs: 1500, state: 'failed', change: null },
      { action: 'search', line: 'needle', durationMs: 2000, state: 'failed' },
    ]);
  });

  it('reads a tool it does not know as a command, and a running command with no time', () => {
    const rows = rowsOf(
      stepEvent(1, { kind: 'agent.launched', ...launch }),
      tool(2, 'shell', 'npm test'),
      tool(3, 'Read', 'src/a.ts', { status: 'unfinished' }),
      stepEvent(4, {
        kind: 'command.started',
        spanId: 'c',
        actor: 'agent',
        repo: 'r',
        cwd: 'w/r',
        executable: 'ls',
        args: [],
      }),
    );

    expect(rows.slice(1)).toMatchObject([
      { action: 'run', line: 'npm test' },
      { action: 'read', state: 'unfinished', durationMs: null },
      { action: 'run', line: 'ls', state: 'running', durationMs: null },
    ]);
  });

  it('folds reads and searches in a row into one line with the summed time', () => {
    const rows = rowsOf(
      stepEvent(1, { kind: 'agent.launched', ...launch }),
      tool(2, 'Read', 'server/a.ts'),
      tool(3, 'Read', 'server/b.ts'),
      tool(4, 'Grep', 'needle'),
      tool(5, 'Grep', 'other'),
      tool(6, 'Read', 'server/a.ts'),
    );

    expect(rows).toHaveLength(2);
    expect(rows[1]).toMatchObject({
      row: 'fold',
      line: 'Read 3 files and searched twice: a.ts, b.ts, needle, other',
      durationMs: 5000,
      reads: 3,
      searches: 2,
    });
  });

  it('words a fold of searches alone, and leaves a single read as its own row', () => {
    const searches = rowsOf(
      stepEvent(1, { kind: 'agent.launched', ...launch }),
      tool(2, 'Grep', 'a'),
      tool(3, 'Glob', 'b'),
    );
    expect(searches[1]).toMatchObject({ row: 'fold', line: 'Searched twice: a, b' });

    const single = rowsOf(stepEvent(1, { kind: 'agent.launched', ...launch }), tool(2, 'Read', 'a.ts'));
    expect(single[1]).toMatchObject({ row: 'action', action: 'read' });
  });

  it('breaks a fold at a run, an edit, a note and an HTTP call', () => {
    const rows = rowsOf(
      stepEvent(1, { kind: 'agent.launched', ...launch }),
      tool(2, 'Read', 'a.ts'),
      tool(3, 'Edit', 'a.ts'),
      tool(4, 'Read', 'b.ts'),
      stepEvent(5, { kind: 'agent.message', text: 'Thinking', chars: 8 }),
      tool(6, 'Read', 'c.ts'),
      stepEvent(7, { kind: 'http.call', method: 'GET', url: 'https://x.test', statusCode: 200, durationMs: 5 }),
      tool(8, 'Read', 'd.ts'),
    );

    expect(rows.map((row) => row.row)).toEqual([
      'card',
      'action',
      'action',
      'action',
      'note',
      'action',
      'action',
      'action',
    ]);
  });

  it('makes a note of each message of the agent, and marks a shortened one', () => {
    const rows = rowsOf(
      stepEvent(1, { kind: 'agent.launched', ...launch }),
      stepEvent(2, { kind: 'agent.message', text: 'All of it', chars: 9 }),
      stepEvent(3, { kind: 'agent.message', text: 'The first part', chars: 5000 }),
    );

    expect(rows.slice(1)).toMatchObject([
      { row: 'note', text: 'All of it', shortened: false },
      { row: 'note', text: 'The first part', shortened: true },
    ]);
  });

  it('puts the launch card before its work and keeps commands and tool calls in the order they happened', () => {
    const rows = rowsOf(
      stepEvent(1, { kind: 'agent.launched', ...launch }),
      tool(2, 'Edit', 'first.ts'),
      ...commandEvents(3, 's', { executable: 'make' }),
      tool(5, 'Edit', 'last.ts'),
    );

    expect(rows.map((row) => ('line' in row ? row.line : row.row))).toEqual(['card', 'first.ts', 'make', 'last.ts']);
  });

  it('keeps an HTTP call as a row with its text, and a problem as a card', () => {
    const rows = rowsOf(
      stepEvent(1, {
        kind: 'http.call',
        method: 'GET',
        url: 'https://jira.example/rest/api/2/issue/PROJ-30',
        statusCode: 200,
        durationMs: 340,
      }),
      ...commandEvents(2, 'bad', { executable: 'make', exitCode: 1, actor: 'server' }),
      stepEvent(4, { kind: 'http.call', method: 'GET', url: 'https://x.test', statusCode: 500, durationMs: 5 }),
    );

    expect(rows).toMatchObject([
      { row: 'action', action: 'call', line: 'Jira: read PROJ-30', durationMs: 340 },
      { row: 'card' },
      { row: 'card' },
    ]);
  });

  it('shows a run of git reads as one read row, and any other card as a card', () => {
    const rows = rowsOf(
      stepEvent(1, { kind: 'input.received', name: 'plan', inputKind: 'plan', documentId: 3, summary: 'the plan' }),
      ...commandEvents(2, 'g1', { executable: 'git', args: ['rev-parse', 'HEAD'] }),
      ...commandEvents(4, 'g2', { executable: 'git', args: ['status', '--porcelain'] }),
    );

    expect(rows).toMatchObject([
      { row: 'card' },
      { row: 'action', action: 'read', line: '2 git reads', opens: { type: 'git', reads: 2 } },
    ]);
  });
});
