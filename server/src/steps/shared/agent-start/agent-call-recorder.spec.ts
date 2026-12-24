import { DataSource } from 'typeorm';
import { BacklogChatRepository } from '../../../history/backlog/chat.repository';
import { BacklogRepository } from '../../../history/backlog/backlog.repository';
import { AgentCallRepository } from '../../../history/agent-calls/agent-call.repository';
import { transaction } from '../../../history/database/transaction';
import { addChatSpend } from '../../../history/kept-figures/figure-writes';
import { FigureReads } from '../../../history/kept-figures/figure-reads';
import { repositoryDatabase } from '../../../history/repository.spec-helpers';
import { RunRepository } from '../../../history/runs/run.repository';
import { VisitStartRepository } from '../../../history/visits/visit-start.repository';
import { AgentCallRecorder } from './agent-call-recorder';
import type { AgentLaunchRequest } from './agent-launch-request';
import { CallContexts } from './call-context';

async function withRecorder(
  test: (
    begin: (chatId: string | null) => Promise<number>,
    seedChatSpend: (usd: number) => Promise<void>,
  ) => Promise<void>,
): Promise<void> {
  const db = await repositoryDatabase();
  try {
    const runs = db.app.get(RunRepository);
    const chat = db.app.get(BacklogChatRepository);
    const recorder = new AgentCallRecorder(
      db.app.get(AgentCallRepository),
      runs,
      chat,
      db.app.get(FigureReads),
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
    await test(
      async (chatId) => (await recorder.begin(request, { chatId })).before.chatSpentUsd,
      (usd) => transaction(db.app.get(DataSource), (manager) => addChatSpend(manager, 'chat-9', usd)),
    );
  } finally {
    await db.close();
  }
}

describe('AgentCallRecorder', () => {
  it('starts a launch with the spend its chat has kept so far', () =>
    withRecorder(async (begin, seedChatSpend) => {
      await seedChatSpend(2.5);
      expect(await begin('chat-9')).toBe(2.5);
    }));

  it('starts a launch with no chat, or a chat with no spend, at zero', () =>
    withRecorder(async (begin) => {
      expect(await begin(null)).toBe(0);
      expect(await begin('chat-9')).toBe(0);
    }));
});
