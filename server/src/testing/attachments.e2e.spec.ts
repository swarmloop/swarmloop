import 'reflect-metadata';
import { memorySlot } from './memory-agent-steps';
import { mkdirSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import { AgentLaunchPrep } from '../agent/launch/prep';
import { PlanChatService } from '../api/backlogs/plan-chat.service';
import { RunsController } from '../api/runs.controller';
import type { RunEntity } from '../history/entities';
import { AppConfig } from '../config/env/env';
import { resolveRepoRoot } from '../config/env/repo-root';
import { testEnv } from '../config/env/env.spec-helpers';
import { attachmentsDir, imagesDir } from '../history/files/run-paths';
import { AttachmentStore } from '../history/files/attachment-store';
import { DocumentRepository } from '../history/documents/document.repository';
import { AgentLauncher } from '../steps/shared/agent-start/agent-launcher';
import { RunRepository } from '../history/runs/run.repository';
import { ClaudeRuntime } from '../integrations/agent-runtime/claude/claude.runtime';
import { createFlowHarness } from './flow-harness';
import { BlockAgentRunner } from './result-answer';
import { remember } from './runs.spec-helpers';

const KEY = 'PROJ-490';
const LIST = '/work/brief/attachments';

describe('files with a message or a new run', () => {
  let flow: Awaited<ReturnType<typeof createFlowHarness>>;
  let blocks: BlockAgentRunner;

  beforeEach(async () => {
    blocks = new BlockAgentRunner();
    flow = await createFlowHarness(KEY, {
      blocks,
      realImplement: 'all',
      realReview: true,
      env: { ANTHROPIC_API_KEY: 'sk-ant-test-key-0123456789' },
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const stage = (name: string, text: string) => flow.app.app.get(AttachmentStore).stage(name, Buffer.from(text));

  /** The mounts the real launch prep gives a visit of this run. */
  function mountsOf(step: string, own: { runKey?: string; epicKeys?: string[] } = {}): string[] {
    const config = flow.app.app.get(AppConfig);
    const prep = new AgentLaunchPrep(new AppConfig(testEnv({ SWARMLOOP_ROOT: config.env.SWARMLOOP_ROOT })));
    const launch = prep.prepare(
      {
        prompt: 'short',
        workspace: flow.tree,
        sessionFile: memorySlot(),
        runtime: 'claude',
        model: 'claude-sonnet-5-5',
        agentCalls: 0,
        spentUsd: 0,
        resumeChatId: null,
        runKey: own.runKey ?? KEY,
        epicKeys: own.epicKeys,
        step,
        attemptId: 'attempt-1',
        mounts: [{ hostPath: flow.tree, containerPath: '/work/demo' }],
        tools: 'write',
      },
      new ClaudeRuntime(),
      false,
    );
    return launch.mounts.map((mount) => `${mount.containerPath}${mount.readonly ? ' (read only)' : ''}`);
  }

  it('a file sent with a message is in the attachments folder for the next agents, listed in their prompts', async () => {
    const runs = flow.app.app.get(RunRepository);
    await remember(runs, flow.app.app.get(DocumentRepository), KEY, 'research', 'waiting');
    const file = await stage('notes.txt', 'the notes');
    await flow.app.app.get(PlanChatService).send(KEY, 'see the notes', 'ann', undefined, [file.id]);

    await flow.person('resume');

    expect((await runs.findRun(KEY))!.status).toBe('done');
    expect(readFileSync(join(attachmentsDir(flow.app.app.get(AppConfig), KEY), 'notes.txt'), 'utf8')).toBe('the notes');
    expect(blocks.prompts.length).toBeGreaterThan(5);
    for (const { step, prompt } of blocks.prompts) {
      expect([step, prompt]).toEqual([step, expect.stringContaining(`Attachments:\n`)]);
      expect(prompt).toContain(`- ${LIST}/notes.txt`);
    }
    expect(mountsOf('implement')).toContain(`${LIST} (read only)`);
    expect(mountsOf('code-review-requirements')).toContain(`${LIST} (read only)`);
  });

  it('a file given to a new run reaches the run agents the same way', async () => {
    const file = await stage('shot.png', 'png');
    const sent = await flow.app.app
      .get(RunsController)
      .create(
        { key: KEY, prompt: 'ship the field', projects: ['demo'], attachments: [file.id] },
        { status: () => undefined },
        null,
      );
    expect(sent.key).toBe(KEY);
    await flow.app.pipeline.whenIdle(KEY);

    expect(blocks.prompts.length).toBeGreaterThan(0);
    for (const { prompt } of blocks.prompts) {
      expect(prompt).toContain(`- ${LIST}/shot.png`);
    }
    expect(mountsOf('plan')).toContain(`${LIST} (read only)`);
  });

  it('a run without files has no section in its prompts and no attachments mount', async () => {
    await remember(flow.app.app.get(RunRepository), flow.app.app.get(DocumentRepository), KEY, 'research', 'waiting');
    await flow.person('resume');

    expect(blocks.prompts.length).toBeGreaterThan(5);
    for (const { prompt, freshPrompt } of blocks.prompts) {
      expect(prompt).not.toContain('Attachments');
      expect(freshPrompt ?? '').not.toContain('Attachments');
    }
    expect(mountsOf('implement').filter((mount) => mount.startsWith(LIST))).toEqual([]);
  });

  /** One visit of `part` through the app's real launcher, as the implement step makes it. */
  async function visitOf(part: RunEntity): Promise<(typeof blocks.prompts)[number]> {
    await flow.app.app.get(AgentLauncher).launch({
      root: resolveRepoRoot(flow.app.app.get(AppConfig).env.SWARMLOOP_ROOT, __dirname),
      run: part,
      key: part.key,
      step: 'implement',
      mode: 'agent',
      tools: 'write',
      runtime: 'claude',
      model: 'claude-sonnet-5-5',
      timeLimitMs: 20_000,
      prompt: 'build the screen',
      workspace: flow.tree,
      mounts: [{ hostPath: flow.tree, containerPath: '/work/demo' }],
    });
    return blocks.prompts[blocks.prompts.length - 1];
  }

  async function epicWithFiles(): Promise<RunEntity> {
    const runs = flow.app.app.get(RunRepository);
    const epic = await remember(runs, flow.app.app.get(DocumentRepository), KEY, 'implement', 'running');
    const file = await stage('brief.md', 'the brief');
    await flow.app.app.get(AttachmentStore).claim(KEY, [file.id]);
    const pictures = join(imagesDir(flow.app.app.get(AppConfig), KEY), 'plan', '1');
    mkdirSync(pictures, { recursive: true });
    writeFileSync(join(pictures, 'backlog.png'), 'png');
    return epic;
  }

  it("a part of an epic sees its epic's attachments and approved mockup, read only, and its prompt says where", async () => {
    const epic = await epicWithFiles();
    const part = await flow.app.app.get(RunRepository).openSubtask(`${KEY}-a`, epic.id, 'a');

    const sent = await visitOf(part);

    expect(sent.epicKeys).toEqual([KEY]);
    expect(sent.prompt).toContain(`- /work/brief/epics/${KEY}/attachments/brief.md`);
    expect(sent.prompt).toContain(`- /work/brief/epics/${KEY}/images/`);
    const mounts = mountsOf('implement', { runKey: part.key, epicKeys: sent.epicKeys });
    expect(mounts).toContain(`/work/brief/epics/${KEY}/attachments (read only)`);
    expect(mounts).toContain(`/work/brief/epics/${KEY}/images (read only)`);
    expect(mounts.filter((mount) => mount.startsWith(`${LIST}`) || mount.startsWith('/work/brief/images'))).toEqual([]);
  });

  it('a run that is not a part mounts nothing of another run', async () => {
    const epic = await epicWithFiles();

    const sent = await visitOf(epic);

    expect(sent.epicKeys).toEqual([]);
    expect(sent.prompt).not.toContain('/work/brief/epics');
    expect(mountsOf('implement', { runKey: epic.key, epicKeys: sent.epicKeys })).not.toContainEqual(
      expect.stringContaining('/work/brief/epics'),
    );
  });
});
