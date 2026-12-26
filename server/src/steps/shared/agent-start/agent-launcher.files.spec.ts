import { mkdirSync, mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { RunStop } from '../../../agent/run/stop';
import type { AgentProcessRunner } from '../../../agent/run/runner';
import { AppConfig } from '../../../config/env/env';
import { testEnv } from '../../../config/env/env.spec-helpers';
import { REVIEW_STEPS } from '../../../contract/steps/steps';
import { FakeClock } from '../../../core/fake-clock.spec-helpers';
import { AttachmentStore } from '../../../history/files/attachment-store';
import { checkFilesDir, imagesDir } from '../../../history/files/run-paths';
import { memoryAgentSteps } from '../../../testing/memory-agent-steps';
import { AgentLauncher } from './agent-launcher';

interface Launched {
  root: string;
  config: AppConfig;
  files: AttachmentStore;
  step: string;
  key: string;
  run: { id: number; parentRunId: number | null };
  prompt: string;
  runs?: { findById: (id: number) => Promise<unknown> };
}

/** Launches one visit with the given store and returns what the runner received. */
async function launchedInput({ root, config, files, step, key, run, prompt, runs }: Launched) {
  const sent: { prompt: string; epicKeys?: string[] }[] = [];
  const runner = {
    run: (options: { prompt: string; epicKeys?: string[] }) => {
      sent.push(options);
      return Promise.resolve({
        chatId: null,
        resumed: false,
        killReason: null,
        tokensIn: 0,
        tokensOut: 0,
        usd: 0,
        calls: 1,
      });
    },
  } as unknown as AgentProcessRunner;
  const launcher = new AgentLauncher(
    runner,
    new RunStop(),
    memoryAgentSteps(),
    undefined,
    config,
    files,
    undefined,
    undefined,
    runs as never,
  );
  await launcher.launch({
    root,
    run: { ...run, agentCalls: 0, spentUsd: 0, activeAttempt: 'attempt-1' },
    key,
    step,
    mode: 'agent',
    tools: 'write',
    runtime: 'cursor',
    model: 'm',
    timeLimitMs: 20_000,
    prompt,
    workspace: root,
    mounts: [{ hostPath: root, containerPath: '/work/demo' }],
  });
  return sent[0];
}

describe('AgentLauncher epic files', () => {
  async function launched(parentRunId: number | null) {
    const root = mkdtempSync(join(tmpdir(), 'swarmloop-launcher-epic-'));
    const config = new AppConfig(testEnv({ SWARMLOOP_ROOT: root }));
    const files = new AttachmentStore(config, new FakeClock());
    const spec = await files.stage('spec.md', Buffer.from('spec'));
    await files.claim('EPIC-1', [spec.id]);
    mkdirSync(join(imagesDir(config, 'EPIC-1'), 'plan', '1'), { recursive: true });
    writeFileSync(join(imagesDir(config, 'EPIC-1'), 'plan', '1', 'backlog.png'), 'x');
    const runs = { findById: async (id: number) => (id === 1 ? { id: 1, key: 'EPIC-1', parentRunId: null } : null) };
    return launchedInput({
      root,
      config,
      files,
      step: 'implement',
      key: 'part-1',
      run: { id: 2, parentRunId },
      prompt: 'build the screen',
      runs,
    });
  }

  it('gives a part the key of its epic and says where the epic files and pictures are', async () => {
    const input = await launched(1);
    expect(input.epicKeys).toEqual(['EPIC-1']);
    expect(input.prompt).toContain('- /work/brief/epics/EPIC-1/attachments/spec.md');
    expect(input.prompt).toContain('- /work/brief/epics/EPIC-1/images/');
  });

  it('gives a run that is not a part no epic and its prompt as before', async () => {
    const input = await launched(null);
    expect(input.epicKeys).toEqual([]);
    expect(input.prompt).not.toContain('Attachments:');
    expect(input.prompt).not.toContain('/work/brief/epics');
  });
});

describe('AgentLauncher kept check files', () => {
  async function promptOf(step: string, kept: boolean): Promise<string> {
    const root = mkdtempSync(join(tmpdir(), 'swarmloop-launcher-check-files-'));
    const config = new AppConfig(testEnv({ SWARMLOOP_ROOT: root }));
    const files = new AttachmentStore(config, new FakeClock());
    if (kept) {
      const dir = join(checkFilesDir(config, 'run-1'), '1', 'web', '1');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'trace.zip'), 'x');
    }
    const input = await launchedInput({
      root,
      config,
      files,
      step,
      key: 'run-1',
      run: { id: 1, parentRunId: null },
      prompt: 'do the work',
    });
    return input.prompt;
  }

  it.each(['implement', ...REVIEW_STEPS])('tells the %s visit where the run kept its check files', async (step) => {
    const prompt = await promptOf(step, true);
    expect(prompt).toContain('Attachments:');
    expect(prompt).toContain('/work/brief/images/check-files/');
  });

  it.each(['implement', ...REVIEW_STEPS])(
    'says nothing of check files to the %s visit when the run kept none',
    async (step) => {
      const prompt = await promptOf(step, false);
      expect(prompt).not.toContain('check-files');
      expect(prompt).not.toContain('Attachments:');
    },
  );
});
