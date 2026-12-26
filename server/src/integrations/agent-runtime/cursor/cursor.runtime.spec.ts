import Database from 'better-sqlite3';
import { mkdirSync, mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { CursorRuntime } from './cursor.runtime';

describe('CursorRuntime', () => {
  const runtime = new CursorRuntime();
  const mounts = [{ containerPath: '/work/demo' }];

  it('names itself for a person', () => {
    expect(runtime.displayName).toBe('Cursor');
  });

  it('counts no shell edits, whatever the stream holds', () => {
    const bash = JSON.stringify({
      type: 'assistant',
      message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: "sed -i 's/a/b/' a.ts" } }] },
    });
    expect(runtime.countShellEdits(bash)).toBe(0);
  });

  it('sets the stored chat mode before a resumed launch', () => {
    const root = mkdtempSync(join(tmpdir(), 'cursor-resume-'));
    try {
      const dir = join(root, '.cursor', 'chats', 'hash', 'chat-1');
      mkdirSync(dir, { recursive: true });
      const db = new Database(join(dir, 'store.db'));
      db.exec('CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT)');
      const stored = Buffer.from(JSON.stringify({ agentId: 'chat-1', mode: 'plan' }), 'utf8').toString('hex');
      db.prepare('INSERT INTO meta (key, value) VALUES (?, ?)').run('0', stored);
      db.close();
      runtime.beforeResume(root, 'chat-1', 'agent');
      const after = new Database(join(dir, 'store.db'), { readonly: true });
      const row = after.prepare('SELECT value FROM meta').get() as { value: string };
      after.close();
      expect(JSON.parse(Buffer.from(row.value, 'hex').toString('utf8')).mode).toBe('default');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('says whether its plan mode has a plan tool', () => {
    expect(runtime.planModeHasPlanTool).toBe(true);
  });

  it('has no helpers and launches a print the same with one', () => {
    const input = { model: 'm', prompt: 'p', mounts, resumeChatId: null, tools: 'plan' as const };
    expect(runtime.hasHelpers).toBe(false);
    expect(runtime.printArgs({ ...input, helper: { model: 'h', prompt: 'r' } })).toEqual(runtime.printArgs(input));
  });

  it('reads the usage and cost of the result line as the whole session', () => {
    const result = JSON.stringify({
      type: 'result',
      total_cost_usd: 0.5,
      usage: { inputTokens: 30, outputTokens: 4, cacheReadTokens: 10, cacheWriteTokens: 5 },
    });
    expect(runtime.finalUsage(result)).toEqual({
      ofSession: true,
      models: [
        { model: null, input: 30, cacheRead: 10, cacheWrite: 5, cacheWriteSplit: null, output: 4, reportedUsd: 0.5 },
      ],
    });
    expect(runtime.finalUsage(JSON.stringify({ type: 'result', result: 'done' }))).toBeNull();
    expect(runtime.finalUsage(JSON.stringify({ type: 'assistant', usage: { outputTokens: 4 } }))).toBeNull();
  });

  it('opens one more directory for reading', () => {
    expect(runtime.readDirArgs('/work/logs')).toEqual(['--add-dir', '/work/logs']);
  });

  it('has no instructions args, so the instructions head the message', () => {
    expect(runtime.instructionsArgs('/work/brief/instructions/implement.md')).toEqual([]);
    expect(runtime.keepsFirstInstructions).toBe(false);
  });

  it('cannot see paid use, so it reads none from a line of its stream', () => {
    expect(runtime.readsPaidUse).toBe(false);
    expect(runtime.paidUseLimit(JSON.stringify({ type: 'result', is_error: false, result: 'done' }))).toBeNull();
  });

  it('loads AGENTS.md and CLAUDE.md by itself', () => {
    expect(runtime.ownRuleFiles()).toEqual(['AGENTS.md', 'CLAUDE.md']);
  });

  it('prints plan mode and agent mode with resume and mcp approval', () => {
    expect(
      runtime.printArgs({
        model: 'grok-4.7',
        prompt: 'read the worktrees',
        mounts,
        resumeChatId: null,
        mode: 'plan',
        tools: 'write',
      }),
    ).toEqual([
      '--print',
      '--output-format',
      'stream-json',
      '--stream-partial-output',
      '--model',
      'grok-4.7',
      '--trust',
      '--workspace',
      '/work/demo',
      '--mode',
      'plan',
      'read the worktrees',
    ]);
    expect(
      runtime.printArgs({
        model: 'grok-4.7',
        prompt: 'write the server',
        mounts,
        resumeChatId: 'chat-1',
        mode: 'agent',
        tools: 'write',
      }),
    ).toEqual([
      '--print',
      '--output-format',
      'stream-json',
      '--stream-partial-output',
      '--model',
      'grok-4.7',
      '--trust',
      '--workspace',
      '/work/demo',
      '--resume',
      'chat-1',
      '--force',
      '--sandbox',
      'disabled',
      'write the server',
    ]);
  });

  it('asks, with no edits and no commands, when a step has no tools', () => {
    const args = runtime.printArgs({
      model: 'grok-4.7',
      prompt: 'answer',
      mounts,
      resumeChatId: null,
      mode: 'plan',
      tools: 'none',
    });
    expect(args).toContain('ask');
    expect(args).not.toContain('--force');
  });

  describe('effort', () => {
    const args = ['--print', '--model', 'grok-4.7', '--trust', 'go'];
    const withList = new CursorRuntime();
    withList.setModelIds(['grok-4.7', 'grok-4.7-high', 'grok-4.7-xhigh']);

    it('swaps the model id for the one with the level', () => {
      const launch = withList.withEffort({ model: 'grok-4.7', args, unsetEnv: [] }, 'high');
      expect(launch.model).toBe('grok-4.7-high');
      expect(launch.args).toEqual(['--print', '--model', 'grok-4.7-high', '--trust', 'go']);
    });

    it('leaves an old id that names its effort unchanged', () => {
      const old = { model: 'grok-4.7-high', args: ['--model', 'grok-4.7-high'], unsetEnv: [] };
      expect(withList.efforts('grok-4.7-high')).toEqual([]);
      expect(withList.withEffort(old, 'low')).toBe(old);
    });

    it('has no levels until a list is set', () => {
      expect(runtime.efforts('grok-4.7')).toEqual([]);
      expect(withList.efforts('grok-4.7')).toEqual(['high', 'xhigh']);
    });
  });
});
