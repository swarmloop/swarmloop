import { storedReview } from '../../../agent-result/stored-review';
import { latest } from '../status';
import { REVIEW_KINDS } from '../run-view.types';
import type { CheckCommandView, StepView, VisitView } from '../../../contract/api';
import { isRendererSample } from '../../../history/visits/visit';
import { isEffort } from '../../../contract/steps/effort';
import type { AgentCallView } from '../../../contract/steps/agent-call';
import type { ExchangeLog } from '../../../history/agent-calls/agent-call';
import type {
  DocumentEntity,
  StepStatEntity,
  CheckCommandEntity,
  ResourceSampleEntity,
} from '../../../history/entities';

/** What the log keeps that is not an exchange of the chat: a helper's call, a keep-warm ping and the mark where pings stopped. */
const NOT_EXCHANGES = new Set(['helper', 'ping', 'ping-stop']);

/**
 * The cost row the log's migration made for an old visit that had no exchange: it carries the visit's cost and nothing
 * a call has (no chat, no start reason, no counted request). It is no launch. A call whose texts the retention pass
 * removed is not such a row: it keeps its request count, so the visit shows the same launches before and after.
 */
function isBackfilledCost(row: ExchangeLog['rows'][number]): boolean {
  return row.chatId === null && row.startReason === null && row.usage === null && row.prices === null;
}

/** One agent launch of a stored visit: its first and last call, which are the same call when it had no follow-up. */
interface Launch {
  firstId: number;
  lastId: number;
  model: string;
  durationMs: number;
}

/**
 * The agent launches of one stored visit: a launch is its first call and the follow-ups after it, each linked to the
 * call before by `previousId`. Its duration is the sum of its calls. The backfilled cost row of an old visit is no launch. Whether a call still has its texts does not matter here, and the
 * texts themselves are not read.
 */
export function launchesOf(log: ExchangeLog, statId: number): Launch[] {
  const launches: Launch[] = [];
  const byLastCall = new Map<number, Launch>();
  for (const row of log.rows) {
    if (row.stepStatId !== statId || NOT_EXCHANGES.has(row.kind) || isBackfilledCost(row)) {
      continue;
    }
    const launch =
      row.startReason === 'follow-up' && row.previousId !== null ? byLastCall.get(row.previousId) : undefined;
    if (launch) {
      byLastCall.delete(row.previousId!);
      launch.lastId = row.id;
      launch.durationMs += row.durationMs;
      byLastCall.set(row.id, launch);
      continue;
    }
    const first = { firstId: row.id, lastId: row.id, model: row.model, durationMs: row.durationMs };
    launches.push(first);
    byLastCall.set(row.id, first);
  }
  return launches;
}

/** The agent exchanges of one stored visit, one per launch, without their texts. */
export function exchangesOf(log: ExchangeLog, statId: number): AgentCallView[] {
  return launchesOf(log, statId).map((launch) => ({
    id: launch.firstId,
    model: launch.model,
    durationMs: launch.durationMs,
  }));
}

/** The effort a stored visit ran with, left out when it ran at its runtime's default. */
export function effortOf(stat: StepStatEntity): Pick<VisitView, 'effort' | 'effortNote'> {
  if (!stat.effort || !isEffort(stat.effort)) {
    return {};
  }
  return { effort: stat.effort, ...(stat.effortNote ? { effortNote: stat.effortNote } : {}) };
}

/** The resource samples of one stored visit, without the browser's renderer, whose samples are kept for the checks report. */
export function samplesOf(samples: ResourceSampleEntity[], statId: number): VisitView['samples'] {
  return samples
    .filter((sample) => sample.stepStatId === statId && !isRendererSample(sample.source))
    .map((sample) => ({
      at: sample.sampledAt,
      cpu: sample.cpuPercent,
      memory: sample.rssBytes,
      source: sample.source ?? 'agent',
    }));
}

/** The commands of the checks visits of a run. */
export function commandViewsOf(rows: CheckCommandEntity[]): CheckCommandView[] {
  return rows.map((row) => ({
    attempt: row.attemptId,
    index: row.commandIndex,
    repo: row.repo,
    command: row.command,
    name: row.name,
    status: row.status as CheckCommandView['status'],
    startedAt: row.startedAt,
    endedAt: row.endedAt,
    exitCode: row.exitCode,
  }));
}

/** The commands of the latest checks attempt: the rows of the attempt of the newest row. */
export function latestCommandViews(rows: CheckCommandEntity[]): CheckCommandView[] {
  const newest = rows.reduce<CheckCommandEntity | undefined>(
    (last, row) => (!last || row.id > last.id ? row : last),
    undefined,
  );
  return commandViewsOf(rows.filter((row) => row.attemptId === newest?.attemptId));
}

/** The decision of each reviewer that wrote one. */
export function reviewChecks(documents: DocumentEntity[]): StepView['checks'] {
  return REVIEW_KINDS.map((kind) => {
    const body = latest(documents, kind);
    const name = kind.replace('review_', '');
    const decision = storedReview(name, documents)?.decision;
    return { name, decision: decision ? `decision: ${decision}` : null, body: body ?? '' };
  }).filter((check) => check.body !== '');
}
