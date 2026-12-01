import type { EntityManager, Repository } from 'typeorm';
import { ERROR_CODES } from '../../contract/reasons/error-codes';
import type { AgentCallRepository } from '../agent-calls/agent-call.repository';
import { summarizeSamples } from './visit';
import type { VisitDraft } from './visit';
import { StepStatEntity, ResourceSampleEntity, HttpCallEntity, DocumentEntity } from '../entities';
import type { RunEntity } from '../entities';

export interface VisitTables {
  stepStats: Repository<StepStatEntity>;
  samples: Repository<ResourceSampleEntity>;
  httpCalls: Repository<HttpCallEntity>;
  documents: Repository<DocumentEntity>;
}

export function tablesOf(manager: EntityManager): VisitTables {
  return {
    stepStats: manager.getRepository(StepStatEntity),
    samples: manager.getRepository(ResourceSampleEntity),
    httpCalls: manager.getRepository(HttpCallEntity),
    documents: manager.getRepository(DocumentEntity),
  };
}

/** How a visit that ended on a provider limit is recorded. */
export const LIMIT_VISIT = { status: 'interrupted', killReason: ERROR_CODES.RUNTIME_LIMIT } as const;

/** The number the next visit of a step gets: the visits of the step before it that were no provider limit, plus one. */
export async function nextAttempt(stepStats: Repository<StepStatEntity>, runId: number, step: string): Promise<number> {
  // A launch that ended on a provider limit is no attempt: the visit after it keeps the number.
  const all = await stepStats.count({ where: { runId, step } });
  const limited = await stepStats.count({ where: { runId, step, ...LIMIT_VISIT } });
  return all - limited + 1;
}

export async function insertVisit(
  { stepStats, samples, httpCalls, documents }: VisitTables,
  calls: AgentCallRepository,
  run: RunEntity,
  visit: VisitDraft,
  attemptId: string | null,
): Promise<StepStatEntity> {
  const stats = summarizeSamples(visit.samples);
  const now = visit.finishedAt;
  const stat = await stepStats.save(
    stepStats.create({
      runId: run.id,
      step: visit.step,
      attempt: await nextAttempt(stepStats, run.id, visit.step),
      runtime: visit.runtime ?? null,
      model: visit.model,
      effort: visit.effort ?? null,
      effortNote: visit.effortNote ?? null,
      mode: visit.mode,
      startedAt: visit.startedAt,
      stepStartedAt: run.stepStartedAt,
      finishedAt: visit.finishedAt,
      durationMs: visit.durationMs,
      status: visit.status,
      exitCode: visit.exitCode,
      killReason: visit.killReason,
      reasonCode: visit.code ?? null,
      tokensIn: visit.tokensIn,
      tokensOut: visit.tokensOut,
      usd: visit.usd,
      cpuAvg: stats.cpuAvg,
      cpuPeak: stats.cpuPeak,
      memAvg: stats.memAvg,
      memPeak: stats.memPeak,
      resumed: visit.resumed ? 1 : 0,
      preparedMs: visit.preparedMs ?? null,
      shellEdits: visit.shellEdits ?? 0,
      checkedCommits: visit.checkedCommits ? JSON.stringify(visit.checkedCommits) : null,
      attemptId,
    }),
  );
  for (const sample of visit.samples) {
    await samples.save(
      samples.create({
        stepStatId: stat.id,
        sampledAt: sample.sampledAt,
        cpuPercent: sample.cpuPercent,
        rssBytes: sample.rssBytes,
        source: sample.source,
      }),
    );
  }
  await calls.linkVisit(visit.callIds ?? [], stat.id);
  for (const call of visit.httpCalls) {
    await httpCalls.save(
      httpCalls.create({
        runId: run.id,
        stepStatId: stat.id,
        provider: call.provider,
        method: call.method,
        url: call.url,
        statusCode: call.statusCode,
        durationMs: call.durationMs,
        error: call.error,
        createdAt: now,
      }),
    );
  }
  for (const document of visit.documents ?? (visit.document ? [visit.document] : [])) {
    const latest = await documents.findOne({
      where: { runId: run.id, kind: document.kind },
      order: { id: 'DESC' },
    });
    if (document.perVisit || latest?.body !== document.body) {
      await documents.save(
        documents.create({
          runId: run.id,
          stepStatId: stat.id,
          kind: document.kind,
          attempt: stat.attempt,
          body: document.body,
          path: '',
          createdAt: now,
        }),
      );
    }
  }
  return stat;
}
