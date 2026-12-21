import type { DataSource } from 'typeorm';
import type { AgentCallRepository } from './agent-call.repository';
import { BacklogTurnEntity } from '../backlog/planner.entities';
import { seedPastPing } from '../past-ping.spec-helpers';

const AT = '2026-11-26T10:00:00.000Z';

/** What a seeded row of the log holds. The usd and the tokens land on the row as one model request. */
export interface SeededCall {
  runKey: string;
  step?: string;
  attemptId?: string;
  usd?: number;
  /** The four kinds of token of the row, in this order of the contract. */
  input?: number;
  cacheRead?: number;
  cacheWrite?: number;
  output?: number;
  /** The stored visit the row is linked to; unlinked when left out. */
  statId?: number;
  chatId?: string;
}

let nextChat = 0;

const COMMON = { startedAt: AT, runtime: 'claude', model: 'claude-opus-5-5', requestText: 'ask' };

/** Stores the prompt and answer of a call a spec wrote straight into the log's table, as the log's writer stores them. */
export async function seedTexts(data: DataSource, id: number, request: string, response: string): Promise<void> {
  await data.query(`INSERT INTO agent_exchange_texts (id, request_text, response_text) VALUES ($1, $2, $3)`, [
    id,
    request,
    response,
  ]);
}

/** Counts, ends and links an opened row as the launcher does, and returns its id. It does not wait for the background work of a spec, which may hold some on purpose. */
async function settle(log: AgentCallRepository, id: number, call: Omit<SeededCall, 'runKey'>): Promise<number> {
  await log.addRequest(id, {
    model: COMMON.model,
    input: call.input ?? 0,
    cacheRead: call.cacheRead ?? 0,
    cacheWrite: call.cacheWrite ?? 0,
    output: call.output ?? 0,
    usd: call.usd ?? 0,
    price: {},
  });
  await log.finish(id, { endKind: 'done', finishedAt: AT, durationMs: 1000, responseText: 'ok' });
  if (call.statId !== undefined) {
    await log.linkVisit([id], call.statId);
  }
  return id;
}

/** Writes one finished row of the log through its repository, as the launcher writes it, and returns its id. */
export async function seedCall(log: AgentCallRepository, call: SeededCall): Promise<number> {
  const id = await log.open({
    ...COMMON,
    kind: 'call',
    resumed: false,
    runKey: call.runKey,
    step: call.step ?? 'implement',
    chatId: call.chatId ?? `chat-${(nextChat += 1)}`,
    ...(call.attemptId ? { attemptId: call.attemptId } : {}),
  });
  return settle(log, id, call);
}

/**
 * Writes one finished row of a backlog planner turn's launch, which the log keys by the turn, and returns its id.
 * The turn's own row is stored first when it is not, since the log keeps the turn's usd and tokens on it.
 */
export async function seedTurnCall(
  log: AgentCallRepository,
  call: Omit<SeededCall, 'runKey'> & { turnKey: string },
): Promise<number> {
  const { manager } = (log as unknown as { dataSource: DataSource }).dataSource;
  if (!(await manager.existsBy(BacklogTurnEntity, { turnKey: call.turnKey }))) {
    await manager.insert(BacklogTurnEntity, {
      backlogId: 1,
      turnKey: call.turnKey,
      status: 'running',
      reason: '',
      nextTryAt: null,
      createdAt: AT,
    });
  }
  const id = await log.open({
    ...COMMON,
    kind: 'call',
    resumed: false,
    runKey: undefined,
    turnKey: call.turnKey,
    step: call.step ?? 'backlog-plan',
    chatId: call.chatId ?? `chat-${(nextChat += 1)}`,
  });
  return settle(log, id, call);
}

/** Writes one finished row of a keep-warm ping, which the product no longer writes, and returns its id. */
export async function seedPingCall(data: DataSource, log: AgentCallRepository, call: SeededCall): Promise<number> {
  const chatId = call.chatId ?? `chat-${(nextChat += 1)}`;
  const id = await seedPastPing(data, {
    startedAt: AT,
    chatId,
    previousId: 0,
    runKey: call.runKey,
    dueAt: `due-${chatId}`,
    ...(call.step ? { step: call.step } : {}),
  });
  return settle(log, id, call);
}
