import type { Logger } from '@nestjs/common';
import type { ConnectionsService } from '../../auth/connections/connections.service';
import type { PersonalCredentials } from '../../auth/tokens/personal-credentials.service';
import { agentsFor } from '../../config/agents/agents';
import type { AppConfig } from '../../config/env/env';
import type { PlanChatLog } from '../../contract/backlog/plan-chat';
import { isSubtask } from '../../contract/steps/subtask';
import { NEEDS_ANSWERS } from '../../contract/reasons/reason-words';
import { waitOf } from '../../contract/states/waits';
import type { DocumentEntity, RunEntity } from '../../history/entities';
import { pendingAnswersOf, pendingQuestionsOf, type PlanChatStore } from '../../history/backlog/plan-chat.store';
import type { DocumentRepository } from '../../history/documents/document.repository';
import type { RunSettings } from '../../history/accounts/run-settings';
import type { RunRepository } from '../../history/runs/run.repository';
import { storedState } from '../../history/run-state';
import type { CredentialCooldownEntity } from '../../history/waits/credential-cooldown.entity';
import type { CooldownKey, RuntimeCooldownRepository } from '../../history/waits/runtime-cooldown.repository';
import type { VisitRepository } from '../../history/visits/visit.repository';
import { cooldownKeysOf } from '../../steps/shared/limits/limit-failover';
import { SUBTASK_ASKING_STEPS } from '../../steps/implement/asking/question';
import { answeredQuestions, OPEN_ITEM_KINDS } from '../../steps/shared/questions/open-items';
import { asksForStarter } from '../../steps/shared/starters/starter-asks';
import { textDigest } from '../../steps/shared/visits/visit-input';
import { lastAttemptOf } from './resume-outages';

/** What the pass needs to read the cooldown keys of the runs that wait on a cooldown. */
interface KeyReaders {
  config: AppConfig;
  runs: RunRepository;
  runSettings: RunSettings;
  credentials?: PersonalCredentials;
}

/**
 * The cooldown keys of the runtimes each run's current step launches, by run key, for the credentials of the run's
 * starter. The runtimes come from the lists the starters have saved now, not from the run's copy. The starters, their
 * settings and the stored credentials of every run are read once. Without a store the keys are `env`.
 */
async function cooldownKeysOfRuns(
  waiting: readonly RunEntity[],
  { config, runs, runSettings, credentials }: KeyReaders,
): Promise<Map<string, CooldownKey[]>> {
  const entries = (await runSettings.ofRuns(waiting)).map(({ run: current, person }, index) => ({
    run: waiting[index],
    person,
    runtimes: agentsFor(config.env, current, waiting[index].currentStep).map((agent) => agent.runtime),
  }));
  if (!credentials) {
    return new Map(
      entries.map(({ run, runtimes }) => [run.key, runtimes.map((runtime) => ({ runtime, credential: 'env' }))]),
    );
  }
  return cooldownKeysOf(entries, runs, credentials);
}

/** The starters among the runs whose connections are all working, from one read. Nobody is healthy without a store of connections. */
async function healthyStartersOf(
  waiting: readonly RunEntity[],
  connections?: ConnectionsService,
): Promise<ReadonlySet<string>> {
  const logins = [...new Set(waiting.flatMap((run) => (run.startedBy ? [run.startedBy] : [])))];
  return connections ? connections.healthyAmong(logins) : new Set();
}

/** One read of the pass: its failure is logged and gives `empty`, so the wakes the read does not serve still run. */
async function readOrLog<T>(logger: Logger, what: string, read: () => Promise<T>, empty: T): Promise<T> {
  try {
    return await read();
  } catch (error) {
    logger.warn(`${what} of this pass failed: ${error instanceof Error ? error.message : String(error)}`);
    return empty;
  }
}

/** The start of a stored answer: its idempotency key and who asks. A part's chat answer is started as its planner's delivery starts it, so the two are one request. */
interface AnswerStart {
  key: string;
  by: 'machine' | 'planner';
}

/** What one wake pass reads before its loop, once for every listed run. */
export interface WaitFacts {
  /** The plan chats by run key: of the runs that can take a message, and of the runs that wait for a question. */
  chats: ReadonlyMap<string, PlanChatLog>;
  /** The attempt of each waiting run's last visit, by run id. */
  attempts: ReadonlyMap<number, string>;
  /** Every cooldown row, when a listed run waits on one. */
  cooldowns: readonly CredentialCooldownEntity[];
  /** The cooldown keys of each run that waits on a cooldown, by run key. */
  cooldownKeys: ReadonlyMap<string, readonly CooldownKey[]>;
  /** The starters of the runs that wait for a reconnect whose connections all work. */
  healthy: ReadonlySet<string>;
  /** The key of the stored, unread answer of each run that waits on its question, by run key: a part's too, whichever it waits on. */
  answered: ReadonlyMap<string, AnswerStart>;
}

/** The stores and settings the reads of a pass take, and the checks that pick the runs whose chats it reads. */
export interface WaitReads {
  logger: Logger;
  config: AppConfig;
  runs: RunRepository;
  runSettings: RunSettings;
  documents: DocumentRepository;
  visits: VisitRepository;
  cooldowns: RuntimeCooldownRepository;
  credentials?: PersonalCredentials;
  connections?: ConnectionsService;
  planChat?: PlanChatStore;
  /** Whether the pass takes messages: the chats of the runs that can take one are read only then. */
  takesMessages: boolean;
  /** Whether the run can take a message now: it is not running, not done and no step of this process holds it. */
  canTakeMessage: (run: RunEntity) => boolean;
}

/** The end of the wait a run is stored with, or undefined for a run with no wait. */
function endOf(run: RunEntity): string | undefined {
  return run.status === 'waiting' ? waitOf(storedState(run).reason?.code)?.end : undefined;
}

/**
 * What the pass looks at, each kind read once for the listed runs: the visits of the runs whose wait names an outage
 * by its attempt, the cooldowns when a run waits on one, and the plan chats of the runs that can take a message or
 * wait for a question.
 */
export async function readWaitFacts(listed: readonly RunEntity[], deps: WaitReads): Promise<WaitFacts> {
  const waitingOn = (ends: readonly string[]): RunEntity[] =>
    listed.filter((run) => {
      const end = endOf(run);
      return end !== undefined && ends.includes(end);
    });
  const named = waitingOn(['time', 'docker', 'disk', 'spend']);
  const stats = named.length > 0 ? await deps.visits.statsOfRuns(named.map((run) => run.id)) : new Map();
  const cooling = waitingOn(['cooldown']);
  const cooldowns = cooling.length > 0 ? await deps.cooldowns.list() : [];
  const connecting = waitingOn(['connection']);
  // A person's answer clears the person's wait of its run, so a waiting run with no wait is read as well. A part
  // whose planner or input wait holds an answer is read too, and its chat with it.
  const answering = listed.filter(
    (run) =>
      run.status === 'waiting' &&
      (isSubtask(run) ? [undefined, 'person', 'planner', 'input'] : [undefined, 'person']).includes(endOf(run)),
  );
  const askingParts = answering.filter((run) => isSubtask(run));
  const chats = await chatsOf(listed, [...new Set([...waitingOn(['planner', 'input']), ...askingParts])], deps);
  const answered = await readOrLog(
    deps.logger,
    'answers',
    () => answeredOfRuns(answering, chats, deps.documents),
    new Map<string, AnswerStart>(),
  );
  const cooldownKeys = await readOrLog(
    deps.logger,
    'cooldown keys',
    () =>
      cooldownKeysOfRuns(cooling, {
        config: deps.config,
        runs: deps.runs,
        runSettings: deps.runSettings,
        credentials: deps.credentials,
      }),
    new Map(),
  );
  const healthy = await readOrLog(
    deps.logger,
    'connections',
    () => healthyStartersOf(connecting, deps.connections),
    new Set<string>(),
  );
  return { chats, attempts: lastAttemptOf(stats), cooldowns, cooldownKeys, healthy, answered };
}

/** The key of one resume per set of answers: a digest of the answered questions and their answers. */
function answerKeyOf(answered: readonly { id: string; answer?: string }[]): string {
  return `answer-${textDigest(
    'answers',
    answered.map((item) => JSON.stringify([item.id, item.answer])),
  )}`;
}

/**
 * The start of the answer a part at implement holds in its chat, or undefined. An answer counts when the part waits on
 * its question (no wait, the person's answers, a planner's wait or the same input), asks nothing newer and holds no
 * escalation that nobody answered; its key and asker are those the planner's own start of the answer uses.
 */
function chatAnswerOf(run: RunEntity, chat: PlanChatLog): AnswerStart | undefined {
  const code = storedState(run).reason?.code;
  const end = endOf(run);
  const waitsOnAnswer = code === undefined || code === NEEDS_ANSWERS || end === 'planner' || end === 'input';
  if (!isSubtask(run) || !waitsOnAnswer || !SUBTASK_ASKING_STEPS.includes(run.currentStep)) return undefined;
  if (pendingQuestionsOf(chat).length > 0 || asksForStarter(chat).length > 0) return undefined;
  const answer = pendingAnswersOf(chat, run.currentStep).at(-1);
  return answer ? { key: `subtask-${answer.key}`, by: 'planner' } : undefined;
}

/** The key of the answers a run holds in its documents, when every open question of it is answered. */
function documentAnswerOf(run: RunEntity, docs: DocumentEntity[]): AnswerStart | undefined {
  const items = answeredQuestions(run, docs);
  return items ? { key: answerKeyOf(items), by: 'machine' } : undefined;
}

/**
 * The start of the stored answer of each waiting run, by run key. A part's answer in its chat is read from the chats the
 * pass read; any other answer is the answered questions of the run, when every open question of it has its answer (a
 * run with one still open is left out, since a resume then is refused for the missing answer and would use up its key).
 * The open items of the runs are read in one query, and only when there is a waiting run.
 */
async function answeredOfRuns(
  waiting: readonly RunEntity[],
  chats: ReadonlyMap<string, PlanChatLog>,
  documents: DocumentRepository,
): Promise<Map<string, AnswerStart>> {
  const answered = new Map<string, AnswerStart>();
  if (waiting.length === 0) return answered;
  const docs = await documents.latestDocuments(
    waiting.map((run) => run.id),
    OPEN_ITEM_KINDS,
  );
  const byRun = new Map<number, DocumentEntity[]>();
  for (const doc of docs) byRun.set(doc.runId, [...(byRun.get(doc.runId) ?? []), doc]);
  for (const run of waiting) {
    const chat = chats.get(run.key);
    const start = (chat && chatAnswerOf(run, chat)) ?? documentAnswerOf(run, byRun.get(run.id) ?? []);
    if (start) answered.set(run.key, start);
  }
  return answered;
}

/**
 * The plan chats of the runs that can take a message after a model host wait, when messages are taken, and of the
 * runs that wait for a question, by run key, in one read. A failed read is logged and gives no chats, so the wakes of
 * the pass still run.
 */
async function chatsOf(
  listed: readonly RunEntity[],
  asking: readonly RunEntity[],
  deps: WaitReads,
): Promise<Map<string, PlanChatLog>> {
  if (!deps.planChat) return new Map();
  const takers = deps.takesMessages ? listed.filter((run) => deps.canTakeMessage(run)) : [];
  try {
    return await deps.planChat.readMany([...new Set([...takers, ...asking])]);
  } catch (error) {
    deps.logger.warn(`message turns of this pass failed: ${error instanceof Error ? error.message : String(error)}`);
    return new Map();
  }
}
