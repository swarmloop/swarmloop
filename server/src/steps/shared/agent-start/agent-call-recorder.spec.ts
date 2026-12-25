import { BacklogChatRepository } from '../../../history/backlog/chat.repository';
import { BacklogRepository } from '../../../history/backlog/backlog.repository';
import { AgentCallRepository } from '../../../history/agent-calls/agent-call.repository';
import { repositoryDatabase } from '../../../history/repository.spec-helpers';
import { NO_USAGE } from '../../../agent/stream/since-recorded';
import { countQueries } from '../../../testing/query-count.spec-helpers';
import { RunRepository } from '../../../history/runs/run.repository';
import { VisitStartRepository } from '../../../history/visits/visit-start.repository';
import { AgentCallRecorder } from './agent-call-recorder';
import type { SpendBefore } from './open-call';
import type { QueryCount } from '../../../testing/query-count.spec-helpers';
import type { AgentLaunchRequest } from './agent-launch-request';
import { CallContexts } from './call-context';

async function withRecorder(
  test: (begin: (chatId: string | null) => Promise<QueryCount<SpendBefore>>) => Promise<void>,
): Promise<void> {
  const db = await repositoryDatabase();
  try {
    const runs = db.app.get(RunRepository);
    const chat = db.app.get(BacklogChatRepository);
    const recorder = new AgentCallRecorder(
      db.app.get(AgentCallRepository),
      runs,
      chat,
      new CallContexts(runs, db.app.get(BacklogRepository), chat, db.app.get(VisitStartRepository)),
      db.clock,
    );
    const run = await runs.openWaiting('run-1', '/target');
    const request = {
      root: db.root,
      run: { id: run.id, agentCalls: 0, spentUsd: 0, activeAttempt: 'attempt-1' },
      key: 'run-1',
      step: 'implement',
      mode: 'agent',
      tools: 'write',
      runtime: 'claude',
      model: 'opus',
      timeLimitMs: 1000,
      prompt: 'go',
      workspace: db.root,
      mounts: [],
    } satisfies AgentLaunchRequest;
    await test((chatId) => countQueries(db.app, async () => (await recorder.begin(request, { chatId })).before));
  } finally {
    await db.close();
  }
}

describe('AgentCallRecorder', () => {
  it("starts a launch with no more than the chat's last call read, and never the chat's kept spend", () =>
    withRecorder(async (begin) => {
      // The first start resolves what later starts find already held.
      await begin(null);
      const noChat = await begin(null);
      const chat = await begin('chat-9');
      // The chat adds one read: its last call.
      expect(chat.statements).toBe(noChat.statements + 1);
      expect(chat.sources.some((source) => source.includes('chat_spend'))).toBe(false);
      expect(chat.result).toEqual({ spentUsd: 0, prior: NO_USAGE });
      expect(noChat.result).toEqual({ spentUsd: 0, prior: NO_USAGE });
    }));
});
