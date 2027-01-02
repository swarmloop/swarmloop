import type { AppConfig } from '../../../config/env/env';
import { agentFor } from '../../../config/agents/agents';
import type { StepView, VisitView } from '../../../contract/api';
import type { LiveSample } from '../../../contract/views/live';
import { visitKey } from '../../../contract/steps/visit-key';
import type { DocumentEntity, RunEntity, StepStatEntity } from '../../../history/entities';
import { figuresOf, ranOn, type AgentCallRow } from '../../../history/agent-calls/agent-call';
import type { AgentCallRepository } from '../../../history/agent-calls/agent-call.repository';
import type { StepEventLog } from '../../../history/documents/step-event.log';
import type { DocumentRepository } from '../../../history/documents/document.repository';
import type { RunRepository } from '../../../history/runs/run.repository';
import type { VisitRepository } from '../../../history/visits/visit.repository';
import type { LiveHub } from '../../../live/live.hub';
import { requireReviewer } from '../../../contract/steps/steps';
import { storedReview } from '../../../agent-result/stored-review';
import { requireRun } from '../../run-queries/run';
import type { stepMeta } from '../../run-queries/run';
import { textSize } from '../../run-queries/log';
import { reviewerVisitWord, storedVisitWord, visitLive } from '../stored-status';
import type { LatestRow, StepStatuses } from '../../../history/step-status';
import { belongsToVisit, documentView, visitLogMessages, visitLogReader } from './documents';
import { effortOf, exchangesOf, samplesOf } from './visit-parts';

/** What the reviewer steps read of the service that builds them. */
interface ReviewerStepDeps {
  runs: RunRepository;
  documents: DocumentRepository;
  visits: VisitRepository;
  calls: Pick<AgentCallRepository, 'rowsOfAttempt' | 'rowsOfVisit'>;
  events: Pick<StepEventLog, 'agentTextsOf'>;
  /** The newest status row of each step of the run: a reviewer's live visit is the one its open row says is running. */
  statuses: Pick<StepStatuses, 'latest'>;
  config: AppConfig;
  live?: Pick<LiveHub, 'samplesOf'>;
  /** True while the code-review step runs, so its reviewers write the run's active attempt. */
  reviewRunning: (run: RunEntity) => boolean;
  runningVisit: (
    run: RunEntity,
    name: string,
    previousAttempt: number,
    samples?: LiveSample[],
    last?: Pick<StepStatEntity, 'finishedAt'> | null,
    ran?: { model: string } | null,
  ) => Promise<VisitView>;
  meta: (run: RunEntity, name: string) => ReturnType<typeof stepMeta>;
}

/** The size of what a reviewer's stored events said in one attempt: 0 bytes when it stored none. */
function loggedSize(said: ReadonlyMap<string, string[]>, attemptId: string | null) {
  return { attemptId, ...textSize((attemptId ? (said.get(attemptId) ?? []) : []).join('\n')) };
}

const reviewKind = (name: string): string => `review_${name.slice('code-review-'.length)}`;

/** The step view of one reviewer of code review. */
export class ReviewerSteps {
  constructor(private readonly deps: ReviewerStepDeps) {}

  async step(key: string, name: string): Promise<StepView> {
    const { runs, documents: documentRepository, visits: visitRepository } = this.deps;
    const run = await requireRun(runs, key);
    const documents = await documentRepository.listDocuments(run.id);
    const runStats = await visitRepository.listStats(run.id);
    const row = (await this.deps.statuses.latest(run.id)).get(name);
    const visits = await this.visitsOf(run, name, documents, runStats, row, runStats.at(-1) ?? null);
    return { step: name, ...(await this.deps.meta(run, name)), visits, checks: [] };
  }

  /**
   * The visits of one reviewer built from the rows given: the visit rows of the run (those of the reviewer and of the
   * code review are read), the documents of the reviewer's kinds and the reviewer's newest status row `row`. `last` is the
   * run's last visit row, where the running visit's wait begins; it is read when the caller leaves it out.
   */
  async visitsOf(
    run: RunEntity,
    name: string,
    documents: DocumentEntity[],
    runStats: StepStatEntity[],
    row: LatestRow | undefined,
    last?: Pick<StepStatEntity, 'finishedAt'> | null,
  ): Promise<VisitView[]> {
    const { visits: visitRepository, live } = this.deps;
    const own = runStats.filter((stat) => stat.step === name);
    if (own.length > 0) {
      return this.angleVisits(run, name, documents, own, row, last);
    }
    const stats = runStats.filter((stat) => stat.step === 'code-review');
    const samples = await visitRepository.listSamples(stats.map((stat) => stat.id));
    const kind = reviewKind(name);
    const parentRunning = this.deps.reviewRunning(run);
    const ownedStats = stats.filter((stat) =>
      documents.some((document) => document.stepStatId === stat.id && document.kind === kind),
    );
    // A visit that ran shows what it shows today; a running one names its own launch's model.
    const model = agentFor(this.deps.config.env, run, name)?.model ?? null;
    const showsOpen = visitLive(name, row, run);
    const open = showsOpen ? await this.loggedBy(run.activeAttempt, name) : null;
    const latest = ownedStats.at(-1);
    const done = latest && !parentRunning ? (await this.loggedBy(null, name, latest.id))?.figures : null;
    const said = await this.saidIn(
      run,
      name,
      ownedStats.map((stat) => stat.attemptId),
    );
    const visits: VisitView[] = ownedStats.map((stat, index) => {
      const latestDone = index === ownedStats.length - 1 && !parentRunning;
      const owned = documents.filter((document) => document.stepStatId === stat.id && document.kind === kind);
      const shown = owned.map(documentView);
      const verdict =
        storedReview(
          requireReviewer(name),
          documents.filter((document) => document.stepStatId === stat.id),
        )?.decision ?? null;
      return {
        id: stat.id,
        key: visitKey(stat.id),
        attempt: index + 1,
        status: reviewerVisitWord(requireReviewer(name), stat, documents),
        model,
        ...effortOf(stat),
        mode: 'agent' as const,
        durationMs: stat.durationMs,
        tokensIn: (latestDone && done?.tokensIn) || 0,
        tokensOut: (latestDone && done?.tokensOut) || 0,
        usd: (latestDone && done?.usd) || 0,
        cpuAvg: stat.cpuAvg,
        cpuPeak: stat.cpuPeak,
        memAvg: stat.memAvg,
        memPeak: stat.memPeak,
        killReason: stat.killReason,
        decision: verdict ? `decision: ${verdict}` : null,
        ...loggedSize(said, stat.attemptId),
        documents: shown,
        logMessages: visitLogMessages(shown, visitLogReader(stat)),
        exchanges: [],
        samples: samplesOf(samples, stat.id),
      };
    });
    if (showsOpen) {
      visits.push({
        ...(await this.deps.runningVisit(
          run,
          name,
          visits.length,
          live?.samplesOf(run.key, name),
          last,
          open?.ran ?? null,
        )),
        model: open?.ran?.model ?? null,
        mode: 'agent',
        status: 'running',
        ...(open?.figures ?? {}),
      });
    }
    return visits;
  }

  /**
   * The attempt a visit's agent ran in. A reviewer's own visit stores no attempt id: it is the attempt of the log rows
   * linked to the visit, else, for its latest visit while the review runs, the active attempt.
   */
  private attemptOf(stat: StepStatEntity, running: string | null, rows: readonly AgentCallRow[]): string | null {
    return stat.attemptId ?? rows.find((row) => row.stepStatId === stat.id && row.attemptId)?.attemptId ?? running;
  }

  /** What a reviewer's stored events said in each of these attempts, in one read. */
  private saidIn(run: RunEntity, name: string, attemptIds: readonly (string | null)[]) {
    return this.deps.events.agentTextsOf(
      run.id,
      name,
      attemptIds.filter((id): id is string => id !== null),
    );
  }

  /**
   * What the log holds for this reviewer: the rows of a stored visit when `statId` is given, else the rows of the
   * attempt that no stored visit holds yet, with what the newest call ran on. Null when it holds none.
   */
  private async loggedBy(attemptId: string | null, name: string, statId?: number) {
    const { calls } = this.deps;
    const held =
      statId === undefined ? (attemptId ? await calls.rowsOfAttempt(attemptId) : []) : await calls.rowsOfVisit(statId);
    const rows = held.filter((row) => row.step === name);
    return rows.length === 0 ? null : { figures: figuresOf(rows), ran: ranOn(rows, name) };
  }

  /** A reviewer visit is the same record as any other step: its own log, exchange, and chart. */
  private async angleVisits(
    run: RunEntity,
    name: string,
    documents: DocumentEntity[],
    stats: StepStatEntity[],
    row: LatestRow | undefined,
    last: Pick<StepStatEntity, 'finishedAt'> | null | undefined,
  ): Promise<VisitView[]> {
    const { visits: visitRepository, live } = this.deps;
    const kind = reviewKind(name);
    const kinds = [kind, 'error'];
    const parentRunning = this.deps.reviewRunning(run);
    const exchanges = await visitRepository.exchangeLog(stats.map((stat) => stat.id));
    const samples = await visitRepository.listSamples(stats.map((stat) => stat.id));
    const attempts = stats.map((stat, index) =>
      this.attemptOf(stat, parentRunning && index === stats.length - 1 ? run.activeAttempt : null, exchanges.rows),
    );
    const said = await this.saidIn(run, name, attempts);
    const visits = stats.map((stat, index) => {
      const verdict =
        storedReview(
          requireReviewer(name),
          documents.filter((document) => document.stepStatId === stat.id),
        )?.decision ?? null;
      const shown = documents
        .filter((document) => belongsToVisit(document, stat.id, kinds, index === stats.length - 1))
        .map(documentView);
      return {
        id: stat.id,
        key: visitKey(stat.id),
        attempt: stat.attempt,
        status: storedVisitWord(stat),
        model: stat.model,
        ...effortOf(stat),
        mode: stat.mode,
        durationMs: stat.durationMs,
        tokensIn: stat.tokensIn,
        tokensOut: stat.tokensOut,
        usd: stat.usd,
        cpuAvg: stat.cpuAvg,
        cpuPeak: stat.cpuPeak,
        memAvg: stat.memAvg,
        memPeak: stat.memPeak,
        killReason: stat.killReason,
        decision: verdict ? `decision: ${verdict}` : null,
        ...loggedSize(said, attempts[index]),
        documents: shown,
        logMessages: visitLogMessages(shown, visitLogReader(stat)),
        exchanges: exchangesOf(exchanges, stat.id),
        samples: samplesOf(samples, stat.id),
      };
    });
    if (visitLive(name, row, run)) {
      visits.push(
        await this.deps.runningVisit(run, name, stats.at(-1)?.attempt ?? 0, live?.samplesOf(run.key, name), last),
      );
    }
    return visits;
  }
}
