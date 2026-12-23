import type { VisitView } from '../../../contract/api';
import { visitKey } from '../../../contract/steps/visit-key';
import type { AppConfig } from '../../../config/env/env';
import type { ExchangeLog } from '../../../history/agent-calls/agent-call';
import type { DocumentEntity, ResourceSampleEntity, RunEntity, StepStatEntity } from '../../../history/entities';
import { visitLogSize } from '../../run-queries/log';
import { runtimeFor } from '../../../integrations/agent-runtime/agent-runtime.registry';
import { angleVerdict, decisionLine, decisionStatus } from '../flow/chips';
import { belongsToVisit, documentView, interruptionOf, visitLogMessages } from './documents';
import { effortOf, exchangesOf, samplesOf } from './visit-parts';

/** What a step's stored visits are built from. */
interface StoredVisitSources {
  run: RunEntity;
  name: string;
  /** The stats of this step only, oldest first. */
  stats: StepStatEntity[];
  documents: DocumentEntity[];
  exchanges: ExchangeLog;
  samples: ResourceSampleEntity[];
  config: AppConfig;
  /** The kinds of document a visit of this step shows. */
  kinds: string[];
}

/** One view per stored visit of a step: its documents, verdict, interruption, log size, exchanges and samples. */
export async function storedVisits({
  run,
  name,
  stats,
  documents,
  exchanges,
  samples,
  config,
  kinds,
}: StoredVisitSources): Promise<VisitView[]> {
  return Promise.all(
    stats.map(async (stat, index) => {
      const owned = documents.filter((document) => document.stepStatId === stat.id);
      const verdict = name === 'code-review' ? angleVerdict(owned) : null;
      const interruption = interruptionOf(owned, stat.id);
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
        preparedMs: stat.preparedMs,
        tokensIn: stat.tokensIn,
        tokensOut: stat.tokensOut,
        usd: stat.usd,
        cpuAvg: stat.cpuAvg,
        cpuPeak: stat.cpuPeak,
        memAvg: stat.memAvg,
        memPeak: stat.memPeak,
        killReason: stat.killReason,
        ...(interruption ? { interruption } : {}),
        decision: verdict ? `decision: ${verdict}` : decisionLine(owned.map((document) => document.body).join('\n')),
        ...(await visitLogSize(config, run.key, name, stat.attemptId)),
        documents: shown,
        logMessages: visitLogMessages(shown, runtimeFor(run.runtime).logEvent),
        exchanges: exchangesOf(exchanges, stat.id),
        samples: samplesOf(samples, stat.id),
      };
    }),
  );
}
