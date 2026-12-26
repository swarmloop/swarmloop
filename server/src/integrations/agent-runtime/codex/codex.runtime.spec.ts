import { mkdtempSync, existsSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { FakeClock } from '../../../core/fake-clock.spec-helpers';
import { CodexRuntime } from './codex.runtime';

describe('CodexRuntime', () => {
  const runtime = new CodexRuntime();
  const mounts = [{ containerPath: '/work/demo' }];

  it('says whether its plan mode has a plan tool', () => {
    expect(runtime.planModeHasPlanTool).toBe(false);
  });

  it('counts no shell edits, whatever the stream holds', () => {
    const bash = JSON.stringify({
      type: 'assistant',
      message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: "sed -i 's/a/b/' a.ts" } }] },
    });
    expect(runtime.countShellEdits(bash)).toBe(0);
  });

  it('has no helpers and launches a print the same with one', () => {
    const input = { model: 'm', prompt: 'p', mounts, resumeChatId: null, tools: 'plan' as const };
    expect(runtime.hasHelpers).toBe(false);
    expect(runtime.printArgs({ ...input, helper: { model: 'h', prompt: 'r' } })).toEqual(runtime.printArgs(input));
  });

  it('cannot see paid use, so it reads none from a line of its stream', () => {
    expect(runtime.readsPaidUse).toBe(false);
    expect(runtime.paidUseLimit(JSON.stringify({ type: 'result', is_error: false, result: 'done' }))).toBeNull();
  });

  it('reads the usage of a turn.completed line as final, without its cached tokens in the input', () => {
    const turn = JSON.stringify({
      type: 'turn.completed',
      usage: { input_tokens: 1000, cached_input_tokens: 800, output_tokens: 10 },
    });
    expect(runtime.finalUsage(turn)).toEqual({
      ofSession: false,
      models: [
        {
          model: null,
          input: 200,
          cacheRead: 800,
          cacheWrite: 0,
          cacheWriteSplit: null,
          output: 10,
          reportedUsd: null,
        },
      ],
    });
    expect(runtime.finalUsage(JSON.stringify({ type: 'item.completed' }))).toBeNull();
  });

  it('loads AGENTS.md by itself', () => {
    expect(runtime.ownRuleFiles()).toEqual(['AGENTS.md']);
  });

  it('prefers the subscription file and rejects an empty pair', () => {
    expect(runtime.credential({ CODEX_AUTH: 'auth', CODEX_API_KEY: 'key' })).toEqual({
      name: 'CODEX_AUTH',
      value: 'auth',
    });
    expect(runtime.credential({ CODEX_API_KEY: 'key' })).toEqual({
      name: 'CODEX_API_KEY',
      value: 'key',
    });
    expect(() => runtime.credential({})).toThrow('CODEX_AUTH or CODEX_API_KEY is missing');
  });

  it('names itself for a person', () => {
    expect(runtime.displayName).toBe('Codex');
  });

  it('mounts the tree read-only for plan and ask only', () => {
    expect(runtime.mountsTreeReadOnly('plan')).toBe(true);
    expect(runtime.mountsTreeReadOnly('ask')).toBe(true);
    expect(runtime.mountsTreeReadOnly('agent')).toBe(false);
    expect(runtime.mountsTreeReadOnly(undefined)).toBe(false);
  });

  describe('launchValue', () => {
    let dataDir: string;
    beforeEach(() => {
      dataDir = mkdtempSync(join(tmpdir(), 'codex-launch-'));
    });
    afterEach(() => {
      rmSync(dataDir, { recursive: true, force: true });
    });

    it('hands the login of CODEX_AUTH refreshed by the store under the data folder', async () => {
      const clock = new FakeClock();
      const auth = { tokens: { access_token: 'a', refresh_token: 'r' }, last_refresh: clock.iso() };
      const seed = Buffer.from(JSON.stringify(auth)).toString('base64');
      // A login new to the server is refreshed at once, so the token endpoint answers here and never the network.
      const answer = { access_token: 'a2', refresh_token: 'r2' };
      const endpoint = jest.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json(answer));
      try {
        const value = await runtime.launchValue({ name: 'CODEX_AUTH', value: seed, owner: null }, { dataDir, clock });
        const launched = JSON.parse(Buffer.from(value, 'base64').toString('utf8')) as typeof auth;
        expect(launched.tokens).toEqual(answer);
        expect(existsSync(join(dataDir, 'codex', 'env', 'auth.json'))).toBe(true);
      } finally {
        endpoint.mockRestore();
      }
    });

    it('hands any other credential as it is', async () => {
      const value = await runtime.launchValue(
        { name: 'CODEX_API_KEY', value: 'key' },
        { dataDir, clock: new FakeClock() },
      );
      expect(value).toBe('key');
      expect(existsSync(join(dataDir, 'codex'))).toBe(false);
    });
  });

  it('prints a fresh run, a resumed run, plan mode, and a brief mount', () => {
    expect(
      runtime.printArgs({
        model: 'gpt-6.1-sol',
        prompt: 'read the worktrees',
        mounts,
        resumeChatId: null,
        mode: 'agent',
        tools: 'write',
      }),
    ).toEqual([
      'exec',
      '--json',
      '--skip-git-repo-check',
      '-m',
      'gpt-6.1-sol',
      '--dangerously-bypass-approvals-and-sandbox',
      'read the worktrees',
    ]);
    expect(
      runtime.printArgs({
        model: 'gpt-6.1-sol',
        prompt: 'write the server',
        mounts,
        resumeChatId: 'thread-1',
        mode: 'agent',
        tools: 'write',
      }),
    ).toEqual([
      'exec',
      '--json',
      '--skip-git-repo-check',
      '-m',
      'gpt-6.1-sol',
      '--dangerously-bypass-approvals-and-sandbox',
      'resume',
      'thread-1',
      'write the server',
    ]);
    expect(
      runtime.printArgs({
        model: 'gpt-6.1-sol',
        prompt: 'read the worktrees',
        mounts,
        resumeChatId: 'thread-1',
        mode: 'plan',
        tools: 'write',
      }),
    ).toEqual([
      'exec',
      '--json',
      '--skip-git-repo-check',
      '-m',
      'gpt-6.1-sol',
      '--dangerously-bypass-approvals-and-sandbox',
      'resume',
      'thread-1',
      'read the worktrees',
    ]);
    expect(
      runtime.printArgs({
        model: 'gpt-6.1-sol',
        prompt: 'read the worktrees',
        mounts,
        resumeChatId: null,
        mode: 'plan',
        tools: 'write',
      }),
    ).toEqual([
      'exec',
      '--json',
      '--skip-git-repo-check',
      '-m',
      'gpt-6.1-sol',
      '--dangerously-bypass-approvals-and-sandbox',
      'read the worktrees',
    ]);
    const withBrief = runtime.printArgs({
      model: 'gpt-6.1-sol',
      prompt: 'read the worktrees',
      mounts: [...mounts, { containerPath: '/work/brief' }],
      resumeChatId: null,
      mode: 'agent',
      tools: 'write',
    });
    withBrief.unshift(...runtime.briefArgs());
    expect(withBrief.slice(0, 2)).toEqual(['--add-dir', '/work/brief']);
    expect(withBrief.at(-1)).toBe('read the worktrees');
    expect(runtime.readDirArgs('/work/logs')).toEqual(['--add-dir', '/work/logs']);
  });

  it('has no instructions args, so the instructions head the message', () => {
    expect(runtime.instructionsArgs('/work/brief/instructions/implement.md')).toEqual([]);
    expect(runtime.keepsFirstInstructions).toBe(false);
  });

  describe('effort', () => {
    const base = { model: 'gpt-6.1-sol', prompt: 'do it', mounts, tools: 'write' as const };

    it('declares low to xhigh and not max', () => {
      expect(runtime.efforts('gpt-6.1-sol')).toEqual(['low', 'medium', 'high', 'xhigh']);
    });

    it('puts the reasoning effort before the prompt', () => {
      const args = runtime.printArgs({ ...base, resumeChatId: null });
      const launch = runtime.withEffort({ model: base.model, args, unsetEnv: [] }, 'high');
      expect(launch.args.slice(launch.args.indexOf('-m'), launch.args.indexOf('-m') + 4)).toEqual([
        '-m',
        'gpt-6.1-sol',
        '-c',
        'model_reasoning_effort=high',
      ]);
      expect(launch.args.at(-1)).toBe('do it');
      expect(launch.unsetEnv).toEqual([]);
    });

    it('keeps the flag before resume on a resumed run', () => {
      const args = runtime.printArgs({ ...base, resumeChatId: 'chat-1' });
      const launch = runtime.withEffort({ model: base.model, args, unsetEnv: [] }, 'low').args;
      expect(launch.indexOf('-c')).toBeLessThan(launch.indexOf('resume'));
    });

    it('launches without an effort exactly as before', () => {
      expect(runtime.printArgs({ ...base, resumeChatId: null })).not.toContain('-c');
    });
  });
});
