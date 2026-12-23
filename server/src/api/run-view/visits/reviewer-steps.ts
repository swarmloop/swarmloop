import type { AppConfig } from '../../../config/env/env';
import { agentFor } from '../../../config/agents/agents';
import type { StepView, VisitView } from '../../../contract/api';
import type { LiveSample } from '../../../contract/views/live';
import { visitKey } from '../../../contract/steps/visit-key';
import type { DocumentEntity, RunEntity, StepStatEntity } from '../../../history/entities';
import { figuresOf } from '../../../history/agent-calls/agent-call';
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
import { decisionStatus } from '../flow/chips';
import { reviewDecision, reviewLaunch, type ReviewReads } from '../flow/review-launch';
import { belongsToVisit, documentView, visitLogMessages, visitLogReader } from './documents';
import { effortOf, exchangesOf, samplesOf } from './visit-parts';

/** What the reviewer steps read of the service that builds them. */
interface ReviewerStepDeps {
  runs: RunRepository;
  documents: DocumentRepository;
  visits: VisitRepository;
  calls: Pick<AgentCallRepository, 'rowsOfAttempt' | 'rowsOfAttemptStep' | 'rowsOfVisit'>;
  events: Pick<StepEventLog, 'launchState' | 'agentText'>;
  config: AppConfig;
  live?: Pick<LiveHub, 'samplesOf'>;
  /** True while the code-review step runs, so its reviewers write the run's active attempt. */
  reviewRunning: (run: RunEntity) => boolean;
  runningVisit: (run: RunEntity, name: string, previousAttempt: number, samples?: LiveSample[]) => Promise<VisitView>;
  meta: (run: RunEntity, name: string) => ReturnType<typeof stepMeta>;
}

const reviewKind = (name: string): string => `review_${name.slice('code-review-'.length)}`;

/** The step view of one reviewer of code review. */
export class ReviewerSteps {
  constructor(private readonly deps: ReviewerStepDeps) {}

  async step(key: string, name: string): Promise<StepView> {
    const { runs, documents: documentRepository, visits: visitRepository } = this.deps;
    const run = await requireRun(runs, key);
    const documents = await documentRepository.listDocuments(run.id);
    const visits = await this.visitsOf(run, name, documents, await visitRepository.listStats(run.id));
    return { step: name, ...(await this.deps.meta(run, name)), visits, checks: [] };
  }

  /**
   * The visits of one reviewer built from the rows given: the visit rows of the run (those of the reviewer and of the
   * code review are read) and the documents of the reviewer's kinds.
   */
  async visitsOf(
    run: RunEntity,
    name: string,
    documents: DocumentEntity[],
    runStats: StepStatEntity[],
  ): Promise<VisitView[]> {
    const { visits: visitRepository, live } = this.deps;
    const own = runStats.filter((stat) => stat.step === name);
    if (own.length > 0) {
      return this.angleVisits(run, name, documents, own);
    }
    const stats = runStats.filter((stat) => stat.step === 'code-review');
    const samples = await visitRepository.listSamples(stats.map((stat) => stat.id));
    const kind = reviewKind(name);
    const parentRunning = this.deps.reviewRunning(run);
    const ownedStats = stats.filter((stat) =>
      documents.some((document) => document.stepStatId === stat.id && document.kind === kind),
    );
    const launch = parentRunning ? await reviewLaunch(this.reads(), run, name) : null;
    const agent = agentFor(this.deps.config.env, run, name);
    const model = agent?.model ?? null;
    const showsOpen = launch !== null && launch.state !== 'none';
    const open = showsOpen ? await this.loggedBy(run.activeAttempt, name) : null;
    const latest = ownedStats.at(-1);
    const done = latest && !parentRunning ? await this.loggedBy(null, name, latest.id) : null;
    const visits: VisitView[] = await Promise.all(
      ownedStats.map(async (stat, index) => {
        const latestDone = index === ownedStats.length - 1 && !parentRunning;
        const owned = documents.filter((document) => document.stepStatId === stat.id && document.kind === kind);
        const shown = owned.map(documentView);
        const verdict =
          (latestDone ? await reviewDecision(this.reads(), run, name, stat.attemptId) : null) ??
          storedReview(
            requireReviewer(name),
            documents.filter((document) => document.stepStatId === stat.id),
          )?.decision ??
          null;
        return {
          id: stat.id,
          key: visitKey(stat.id),
          attempt: index + 1,
          status: decisionStatus(verdict, stat.status),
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
          ...(await this.loggedSize(run, name, stat.attemptId)),
          documents: shown,
          logMessages: visitLogMessages(shown, visitLogReader(stat)),
          exchanges: [],
          samples: samplesOf(samples, stat.id),
        };
      }),
    );
    if (showsOpen) {
      visits.push({
        ...(await this.deps.runningVisit(run, name, visits.length, live?.samplesOf(run.key, name))),
        model,
        mode: 'agent',
        status:
          launch.state === 'launched'
            ? 'running'
            : decisionStatus(await reviewDecision(this.reads(), run, name, run.activeAttempt), 'failed'),
        ...(open ?? {}),
      });
    }
    return visits;
  }

  private reads(): ReviewReads {
    return { events: this.deps.events, calls: this.deps.calls };
  }

  /**
   * The attempt a visit's agent ran in. A reviewer's own visit stores no attempt id: its latest visit is the active
   * attempt while the review runs, else the attempt of the log rows linked to it.
   */
  private async attemptOf(stat: StepStatEntity, running: string | null): Promise<string | null> {
    if (stat.attemptId || running) {
      return stat.attemptId ?? running;
    }
    return (await this.deps.calls.rowsOfVisit(stat.id)).find((row) => row.attemptId)?.attemptId ?? null;
  }

  /** The size of what a reviewer's stored events say in one attempt: 0 bytes when it stored none. */
  private async loggedSize(run: RunEntity, name: string, attemptId: string | null) {
    const texts = attemptId ? await this.deps.events.agentText(run.id, name, attemptId) : [];
    return { attemptId, ...textSize(texts.join('\n')) };
  }

  /**
   * What the log holds for this reviewer: the rows of a stored visit when `statId` is given, else the rows of the
   * attempt that no stored visit holds yet. Null when it holds none.
   */
  private async loggedBy(attemptId: string | null, name: string, statId?: number) {
    const { calls } = this.deps;
    const held =
      statId === undefined ? (attemptId ? await calls.rowsOfAttempt(attemptId) : []) : await calls.rowsOfVisit(statId);
    const rows = held.filter((row) => row.step === name);
    return rows.length === 0 ? null : figuresOf(rows);
  }

  /** A reviewer visit is the same record as any other step: its own log, exchange, and chart. */
  private async angleVisits(
    run: RunEntity,
    name: string,
    documents: DocumentEntity[],
    stats: StepStatEntity[],
  ): Promise<VisitView[]> {
    const { visits: visitRepository, live } = this.deps;
    const kind = reviewKind(name);
    const kinds = [kind, 'error'];
    const parentRunning = this.deps.reviewRunning(run);
    const exchanges = await visitRepository.exchangeLog(stats.map((stat) => stat.id));
    const samples = await visitRepository.listSamples(stats.map((stat) => stat.id));
    const visits = await Promise.all(
      stats.map(async (stat, index) => {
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
          status: decisionStatus(verdict, stat.status),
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
          ...(await this.loggedSize(
            run,
            name,
            await this.attemptOf(stat, parentRunning && index === stats.length - 1 ? run.activeAttempt : null),
          )),
          documents: shown,
          logMessages: visitLogMessages(shown, visitLogReader(stat)),
          exchanges: exchangesOf(exchanges, stat.id),
          samples: samplesOf(samples, stat.id),
        };
      }),
    );
    if (parentRunning && (await reviewLaunch(this.reads(), run, name)).state === 'launched') {
      visits.push(await this.deps.runningVisit(run, name, stats.at(-1)?.attempt ?? 0, live?.samplesOf(run.key, name)));
    }
    return visits;
  }
}
