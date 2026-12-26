import 'reflect-metadata';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import type { SandboxLaunch } from '../sandbox/launch/launch';
import { start } from '../agent/run/runner.spec-helpers';
import { implementAsk, implementFollowUp } from '../steps/implement/implement.prompts';
import { fullPromptBuilder } from '../steps/implement/visit-prompt';
import { launchInstructions } from '../steps/shared/prompts/launch-text';
import { agentLanguageRule } from '../steps/shared/prompts/skill-prompt';
import { DocumentRepository } from '../history/documents/document.repository';
import { RunRepository } from '../history/runs/run.repository';
import { createFlowHarness } from './flow-harness';
import { BlockAgentRunner } from './result-answer';
import { remember } from './runs.spec-helpers';

const KEY = 'PROJ-473';

/** The agent of the real steps, noting for each launch the chat it is told to resume and the chat it answers in. */
class ChatNotes extends BlockAgentRunner {
  readonly chats: { step: string; resumeChatId: string | null; chatId: string | null }[] = [];

  override async run(input: Parameters<BlockAgentRunner['run']>[0] & { resumeChatId?: string | null }) {
    const result = await super.run(input);
    this.chats.push({ step: input.step, resumeChatId: input.resumeChatId ?? null, chatId: result.chatId });
    return result;
  }
}

const resumeOf = (launch: SandboxLaunch): string | null => {
  const at = launch.command.indexOf('--resume');
  return at < 0 ? null : (launch.command[at + 1] ?? null);
};

describe('a chat is resumed, not started again', () => {
  it('resumes the chat research ended with when plan starts', async () => {
    const notes = new ChatNotes();
    const flow = await createFlowHarness(KEY, { blocks: notes });
    try {
      await remember(flow.app.app.get(RunRepository), flow.app.app.get(DocumentRepository), KEY, 'research', 'waiting');
      await flow.person('resume');

      const research = notes.chats.find((launch) => launch.step === 'research');
      const plan = notes.chats.find((launch) => launch.step === 'plan');
      expect(research?.chatId).toBeTruthy();
      expect(research?.resumeChatId).toBeNull();
      expect(plan?.resumeChatId).toBe(research?.chatId);
    } finally {
      await flow.close();
    }
  });

  it('relaunches a launch the time limit killed in the chat it reported', async () => {
    const reported = `${JSON.stringify({ session_id: 'chat-9' })}\n`;
    const finished = `${JSON.stringify({ type: 'result', result: 'summary:\n- done\n' })}\n`;

    const { launches, result } = await start('chat-resume', [{ chunks: [reported] }, { chunks: [finished] }], {
      resumeChatId: null,
      timeLimitMs: 0,
    });

    expect(launches).toHaveLength(2);
    expect(resumeOf(launches[0])).toBeNull();
    expect(resumeOf(launches[1])).toBe('chat-9');
    expect(result.chatId).toBe('chat-9');
  });

  describe('a resumed implement chat', () => {
    const finished = `${JSON.stringify({ type: 'result', result: 'summary:\n- done\n' })}\n`;
    const REPO_RULES = 'Rules of the second repository.';

    /** The implement builder's instructions for a runtime, as the launcher wraps them, and the launch of a follow-up that resumes chat-1. */
    async function resumed(runtime: 'claude' | 'codex') {
      const root = mkdtempSync(join(tmpdir(), 'swarmloop-instructions-e2e-'));
      const mounts = ['api', 'web'].map((name) => {
        const hostPath = join(root, name);
        mkdirSync(hostPath);
        if (name === 'web') writeFileSync(join(hostPath, 'AGENTS.md'), REPO_RULES);
        return { hostPath, containerPath: `/work/${name}` };
      });
      const { instructionsFor } = fullPromptBuilder(
        'implement',
        '{}',
        ['api', 'web'],
        [],
        mounts,
        implementAsk(null),
        [],
      );
      const instructions = launchInstructions(agentLanguageRule(), instructionsFor(runtime));
      const followUp = implementFollowUp('- item', null, [], null);
      const env = { [`AGENTS_IMPLEMENT`]: `${runtime}:m`, CODEX_API_KEY: 'test-key' };
      const run = await start(
        `instructions-${runtime}`,
        [{ chunks: [finished] }],
        { runtime, resumeChatId: 'chat-1', prompt: followUp, instructions, mounts, step: 'implement' },
        env,
      );
      return { launch: run.launches[0], instructions, followUp };
    }

    it('gets the implement skill and the project rules as its instructions file on Claude', async () => {
      const { launch, instructions, followUp } = await resumed('claude');
      const at = launch.command.indexOf('--append-system-prompt-file');
      expect(resumeOf(launch)).toBe('chat-1');
      expect(launch.command[at + 1]).toBe('/work/brief/instructions/implement.md');
      expect(at).toBeLessThan(launch.command.length - 1);
      expect(launch.command.at(-1)).toBe(followUp);
      const brief = launch.mounts.find((mount) => mount.containerPath === '/work/brief');
      const text = readFileSync(join(brief?.hostPath ?? '', 'instructions', 'implement.md'), 'utf8');
      expect(text).toBe(instructions);
      expect(text).toContain('# Implement');
      expect(text).toContain(`Project rules (web):\n${REPO_RULES}`);
      expect(launch.command.at(-1)).not.toContain(REPO_RULES);
    });

    it('gets the same text at the head of its message on Codex', async () => {
      const { launch, instructions, followUp } = await resumed('codex');
      expect(launch.command).toEqual(expect.arrayContaining(['resume', 'chat-1']));
      expect(launch.command.at(-1)).toBe(`${instructions}\n\n${followUp}`);
      expect(instructions).toContain('# Implement');
      expect(instructions).toContain(`Project rules (web):\n${REPO_RULES}`);
      expect(launch.command.join(' ')).not.toContain('--append-system-prompt-file');
    });
  });
});
