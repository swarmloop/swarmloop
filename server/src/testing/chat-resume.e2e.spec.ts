import 'reflect-metadata';
import type { SandboxLaunch } from '../sandbox/launch/launch';
import { start } from '../agent/run/runner.spec-helpers';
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
});
