import type { EntityManager, Repository } from 'typeorm';
import { LIMIT_VISIT } from '../kept-figures/figure-writes';
import type { AgentCallRepository } from '../agent-calls/agent-call.repository';
import { summarizeSamples } from './visit';
import type { VisitDraft } from './visit';
import { holdAttemptCalls, keepVisitFigures, writeVisitSums } from '../kept-figures/visit-sums';
import { rows } from '../database/raw-query';
import { StepStatEntity, ResourceSampleEntity, DocumentEntity, RunEntity } from '../entities';

interface VisitTables {
  stepStats: Repository<StepStatEntity>;
  samples: Repository<ResourceSampleEntity>;
  documents: Repository<DocumentEntity>;
}

export function tablesOf(manager: EntityManager): VisitTables {
  return {
    stepStats: manager.getRepository(StepStatEntity),
    samples: manager.getRepository(ResourceSampleEntity),
    documents: manager.getRepository(DocumentEntity),
  };
}

export { LIMIT_VISIT };

/** What a stored visit leaves behind: its step row, the document rows it stored in draft order, and the run row after it. */
export interface StoredVisit {
  stat: StepStatEntity;
  documents: { id: number; kind: string }[];
  run: RunEntity;
}

/** The number the next visit of a step gets: the visits of the step before it that were no provider limit, plus one. */
export async function nextAttempt(stepStats: Repository<StepStatEntity>, runId: number, step: string): Promise<number> {
  // A launch that ended on a provider limit is no attempt: the visit after it keeps the number.
  const counted = await stepStats
    .createQueryBuilder('stat')
    .select('COUNT(*) - COUNT(*) FILTER (WHERE stat.status = :status AND stat.killReason = :killReason)', 'kept')
    .where('stat.runId = :runId AND stat.step = :step', { runId, step, ...LIMIT_VISIT })
    .getRawOne<{ kept: string }>();
  return Number(counted?.kept ?? 0) + 1;
}

/** Stores a visit; `stepStats` and the other tables belong to the transaction it runs in. */
export async function insertVisit(
  { stepStats, samples, documents }: VisitTables,
  calls: AgentCallRepository,
  run: RunEntity,
  visit: VisitDraft,
  attemptId: string | null,
): Promise<StoredVisit> {
  const stats = summarizeSamples(visit.samples);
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
      cpuAvg: stats.cpuAvg,
      cpuPeak: stats.cpuPeak,
      memAvg: stats.memAvg,
      memPeak: stats.memPeak,
      resumed: visit.resumed ? 1 : 0,
      preparedMs: visit.preparedMs ?? null,
      shellEdits: visit.shellEdits ?? 0,
      checkedCommits: visit.checkedCommits ? JSON.stringify(visit.checkedCommits) : null,
      attemptId,
      kept: 1,
    }),
  );
  if (visit.samples.length > 0) {
    await samples.insert(
      visit.samples.map((sample) => ({
        stepStatId: stat.id,
        sampledAt: sample.sampledAt,
        cpuPercent: sample.cpuPercent,
        rssBytes: sample.rssBytes,
        source: sample.source,
      })),
    );
  }
  const manager = stepStats.manager;
  await calls.linkVisit(visit.callIds ?? [], stat.id, manager);
  await holdAttemptCalls(manager, [stat.id]);
  await writeVisitSums(manager, [stat.id]);
  // The row now holds the sums of its calls, which the saved copy does not.
  const saved = await stepStats.findOneByOrFail({ id: stat.id });
  const stored = await keepRunFigures(manager, saved, stats);
  return { stat: saved, documents: await storeDocuments(documents, stat, visit), run: stored };
}

/**
 * Stores the documents of the visit that changed their kind's latest body, or that are kept on every visit, with one
 * read of the latest bodies and one insert. Returns the rows it stored, in draft order.
 */
async function storeDocuments(
  documents: Repository<DocumentEntity>,
  stat: StepStatEntity,
  visit: VisitDraft,
): Promise<{ id: number; kind: string }[]> {
  const drafts = visit.documents ?? (visit.document ? [visit.document] : []);
  if (drafts.length === 0) {
    return [];
  }
  const latest = new Map(
    (
      await documents
        .createQueryBuilder('document')
        .distinctOn(['document.kind'])
        .select('document.kind', 'kind')
        .addSelect('document.body', 'body')
        .where('document.runId = :runId AND document.kind IN (:...kinds)', {
          runId: stat.runId,
          kinds: [...new Set(drafts.map((draft) => draft.kind))],
        })
        .orderBy('document.kind')
        .addOrderBy('document.id', 'DESC')
        .getRawMany<{ kind: string; body: string }>()
    ).map(({ kind, body }) => [kind, body]),
  );
  const kept = drafts.filter((draft) => {
    const changed = draft.perVisit || latest.get(draft.kind) !== draft.body;
    latest.set(draft.kind, draft.body);
    return changed;
  });
  if (kept.length === 0) {
    return [];
  }
  const { identifiers } = await documents.insert(
    kept.map((draft) => ({
      runId: stat.runId,
      stepStatId: stat.id,
      kind: draft.kind,
      attempt: stat.attempt,
      body: draft.body,
      path: '',
      createdAt: visit.finishedAt,
    })),
  );
  return kept.map(({ kind }, index) => ({ id: Number(identifiers[index].id), kind }));
}

/** Keeps the visit's figures and raises the run's peaks to the visit's, in the visit's transaction. Returns the run row it wrote. */
async function keepRunFigures(
  manager: EntityManager,
  stat: StepStatEntity,
  peaks: { cpuPeak: number; memPeak: number },
): Promise<RunEntity> {
  await keepVisitFigures(manager, stat);
  const [record] = await rows(
    manager,
    `UPDATE runs SET
       cpu_peak = CASE WHEN cpu_peak > :cpuPeak THEN cpu_peak ELSE :cpuPeak END,
       mem_peak = CASE WHEN mem_peak > :memPeak THEN mem_peak ELSE :memPeak END
     WHERE id = :runId RETURNING *`,
    { cpuPeak: peaks.cpuPeak, memPeak: peaks.memPeak, runId: stat.runId },
  );
  return runOf(manager, record);
}

/** The run entity of a stored row, with each column read as the driver reads it (JSON columns parsed, dates as text). */
function runOf(manager: EntityManager, record: Record<string, unknown>): RunEntity {
  const metadata = manager.connection.getMetadata(RunEntity);
  const run = metadata.create(manager.queryRunner) as RunEntity;
  for (const column of metadata.columns) {
    column.setEntityValue(run, manager.connection.driver.prepareHydratedValue(record[column.databaseName], column));
  }
  return run;
}
