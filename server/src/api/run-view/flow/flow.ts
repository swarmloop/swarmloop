import type { DocumentEntity, RunEntity, StepStatEntity } from '../../../history/entities';
import type { RunRow } from '../../../history/runs/reads/listed-runs';
import type { CheckCommandView, FlowView } from '../../../contract/api';
import { SERVICES_STOPPED_WORDS } from '../../../contract/reasons/services-stopped';
import { rebaseWords, returnWords } from './return-words';
import {
  IMPROVE_SKIPPED_NOTE,
  isReviewStep,
  PHASES as CONTRACT_PHASES,
  PHASE_STEPS,
  pipelineStepOf,
  requireReviewer,
} from '../../../contract/steps/steps';
import { readLoopDetail, REBASE_COUNTER } from '../../../history/visits/loop-detail';
import type { LoopEventEntity } from '../../../history/entities';
import { ARTIFACTS } from '../../../steps/contract/artifacts';
import { newestFrom } from '../../../contract/reasons/newest-return';
import { shortLine } from '../../../contract/reasons/short-text';
import { chipAttempts, reportCard, type LaunchCounts } from './chips';
import type { LatestRow } from '../../../history/step-status';
import { storedReading } from '../stored-status';
export { latest } from '../status';
import { PHASES } from '../run-view.types';

/** The token and cost totals a run keeps, and its highest peak: the kept one or the open visits' one. */
export function usageFigures(
  run: Pick<RunEntity, 'spentUsd' | 'tokens' | 'cpuPeak' | 'memPeak'>,
  peaks: { cpuPeak: number; memPeak: number },
): Pick<FlowView['metrics'], 'tokens' | 'usd' | 'cpuPeak' | 'memPeak'> {
  return {
    tokens: run.tokens,
    usd: run.spentUsd,
    cpuPeak: Math.max(run.cpuPeak, peaks.cpuPeak),
    memPeak: Math.max(run.memPeak, peaks.memPeak),
  };
}

export function metrics(
  run: RunRow,
  stats: StepStatEntity[],
  peaks: { cpuPeak: number; memPeak: number },
): FlowView['metrics'] {
  const wall = stats.filter((stat) => !stat.step.startsWith('code-review-'));
  return {
    status: run.status,
    durationMs: run.activeMs,
    closedStarts: wall.flatMap((stat) => (stat.stepStartedAt ? [stat.stepStartedAt] : [])),
    attemptsReview: run.attemptsReview,
    attemptsPipeline: run.attemptsPipeline,
    attemptsChecks: run.attemptsChecks,
    ...usageFigures(run, peaks),
  };
}

/**
 * How a step that went back is said, with where it went: its own note, else its newest line in words. The card of the
 * run page and the stored reading both say it through this one function.
 */
function sentBackSentence(
  run: RunRow,
  stats: StepStatEntity[],
  documents: DocumentEntity[],
  loops: LoopEventEntity[],
  rows: CheckCommandView[],
): (name: string) => string | undefined {
  const latestStats = new Map<string, StepStatEntity>();
  for (const stat of stats) {
    latestStats.set(stat.step, stat);
  }
  const edges = returns(run, loops, rows, stats);
  return (name) => {
    const note = returnNote(name, latestStats.get(pipelineStepOf(name)), documents, loops, rows).returnNote;
    if (note) return `${note} → implement`;
    const edge = newestFrom(edges, pipelineStepOf(name));
    return edge?.words ? `${edge.words}${edge.counter === REBASE_COUNTER ? '' : ' → implement'}` : undefined;
  };
}

/**
 * The phases of the flow with the words of the stored reading (stored-status.ts storedReading): each step's word and its
 * last outcome, and its attempts, notes and return note from the stored rows and documents. The code-review phase shows
 * the reviewers the reading shows, then the report.
 */
export async function phases(
  run: RunRow,
  stats: StepStatEntity[],
  documents: DocumentEntity[],
  latest: ReadonlyMap<string, LatestRow>,
  loops: LoopEventEntity[] = [],
  rows: CheckCommandView[] = [],
  serverSteps: ReadonlySet<string> = new Set(),
  launches?: LaunchCounts,
): Promise<FlowView['phases']> {
  const latestStats = new Map<string, StepStatEntity>();
  for (const stat of stats) {
    latestStats.set(stat.step, stat);
  }
  const reading = storedReading(latest, stats, documents, sentBackSentence(run, stats, documents, loops, rows));
  const reviewers = [...reading.board.keys()].filter(isReviewStep);
  const steps = (names: readonly string[]) =>
    Promise.all(
      names.map(async (name) => {
        const parent = pipelineStepOf(name);
        const status = reading.board.get(name) ?? 'idle';
        const outcome = reading.outcomes.get(name);
        return {
          name,
          status,
          current: isReviewStep(name) ? status === 'running' || status === 'preparing' : parent === run.currentStep,
          attempts: await chipAttempts(name, run, stats, documents, latest.get(name), serverSteps, launches),
          ...(status === 'skipped' && name === 'implement-improve' ? { note: IMPROVE_SKIPPED_NOTE } : {}),
          ...(status === 'returned' ? returnNote(name, latestStats.get(parent), documents, loops, rows) : {}),
          ...(outcome === undefined ? {} : { lastOutcome: outcome }),
        };
      }),
    );
  return Promise.all(
    PHASES.map(async (phase) => {
      if (phase.phase !== 'code-review') {
        return { phase: phase.phase, steps: await steps(phase.steps) };
      }
      const reviewerSteps = await steps(reviewers);
      const working = reviewerSteps.filter((step) => step.current).map((step) => requireReviewer(step.name));
      const card = reportCard(
        reading.board.get('code-review') ?? 'idle',
        stats,
        documents,
        latest.get('code-review'),
        working,
      );
      const outcome = reading.outcomes.get('code-review');
      return {
        phase: phase.phase,
        steps: [
          ...reviewerSteps,
          { name: 'code-review', ...card, ...(outcome === undefined ? {} : { lastOutcome: outcome }) },
        ],
      };
    }),
  );
}

type ReturnEdge = FlowView['returns'][number];
const WHY_CHARS = 60;
const CHECKS_COUNTER = 'checks';

/** The latest loop event of a counter. */
function latestLoop(loops: LoopEventEntity[], counter: string): LoopEventEntity | undefined {
  return [...loops].reverse().find((loop) => loop.counter === counter);
}

/** The failed command a checks return names, when its loop event has one; the services when they stopped every command. */
function failedCommand(loop: LoopEventEntity | undefined): string | undefined {
  const detail = readLoopDetail(loop?.detail);
  return detail.commands?.[0] ?? (detail.services ? SERVICES_STOPPED_WORDS : undefined);
}

/** What a counter's latest loop event says: why in short, when it happened and the return in words. */
function loopFacts(counter: string, loops: LoopEventEntity[], rows: CheckCommandView[]): Partial<ReturnEdge> {
  const loop = latestLoop(loops, counter);
  if (!loop) return {};
  const why = counter === CHECKS_COUNTER ? failedCommand(loop) : undefined;
  const text = why ?? shortLine(loop.reason.split('\n')[0] ?? '', WHY_CHARS);
  const words = returnWords(counter, loop, rows);
  return { ...(text ? { why: text } : {}), at: loop.createdAt, ...(words ? { words } : {}) };
}

function issueCount(documents: DocumentEntity[], stat: StepStatEntity | undefined): number | null {
  const own = documents.filter(
    (document) => document.stepStatId === stat?.id && document.kind === ARTIFACTS.issues.kind,
  );
  const body = own[own.length - 1]?.body;
  if (!stat || body === undefined) return null;
  try {
    return ARTIFACTS.issues.parse(body).length;
  } catch {
    return null;
  }
}

function returnNote(
  name: string,
  stat: StepStatEntity | undefined,
  documents: DocumentEntity[],
  loops: LoopEventEntity[],
  rows: CheckCommandView[],
): { returnNote: string } | Record<string, never> {
  const loop = name === CHECKS_COUNTER ? latestLoop(loops, CHECKS_COUNTER) : undefined;
  const words = loop ? returnWords(CHECKS_COUNTER, loop, rows) : undefined;
  if (words) return { returnNote: words };
  const count = issueCount(documents, stat);
  return count === null ? {} : { returnNote: `${count} notes` };
}

/**
 * One line for each (step the rebase started at, step the run went to) of the rebase rows, oldest first: how many
 * times, and the latest one's why, time and words. A row with no detail reads as a rebase at the pipeline.
 */
function rebaseEdges(rebaseRows: LoopEventEntity[]): ReturnEdge[] {
  const groups = new Map<string, { from: string; to: string; rows: LoopEventEntity[] }>();
  for (const row of rebaseRows) {
    const detail = readLoopDetail(row.detail);
    const from = detail.from ?? 'pipeline';
    const to = detail.to ?? from;
    const group = groups.get(`${from}:${to}`) ?? { from, to, rows: [] };
    group.rows.push(row);
    groups.set(`${from}:${to}`, group);
  }
  return [...groups.values()].map(({ from, to, rows }) => {
    const latest = rows[rows.length - 1];
    const why = shortLine(latest.reason.split('\n')[0] ?? '', WHY_CHARS);
    return {
      counter: REBASE_COUNTER,
      count: rows.length,
      from,
      to,
      ...(why ? { why } : {}),
      at: latest.createdAt,
      words: rebaseWords(latest),
    };
  });
}

export function returns(
  run: RunRow,
  loops: LoopEventEntity[] = [],
  rows: CheckCommandView[] = [],
  stats: StepStatEntity[] = [],
): FlowView['returns'] {
  const edges: FlowView['returns'] = [];
  if (run.attemptsReview > 0) {
    edges.push({
      counter: 'review',
      count: run.attemptsReview,
      from: 'code-review',
      to: 'implement',
      ...loopFacts('review', loops, rows),
    });
  }
  // Each automatic rebase raised attemptsPipeline too, so the CI line counts the rest.
  const rebaseRows = loops.filter((loop) => loop.counter === REBASE_COUNTER);
  const ciCount = run.attemptsPipeline - rebaseRows.length;
  if (ciCount > 0) {
    edges.push({
      counter: 'pipeline',
      count: ciCount,
      from: 'pipeline',
      to: 'implement',
      ...loopFacts('pipeline', loops, rows),
    });
  }
  edges.push(...rebaseEdges(rebaseRows));
  if (run.attemptsChecks > 0) {
    edges.push({
      counter: CHECKS_COUNTER,
      count: run.attemptsChecks,
      from: 'checks',
      to: 'implement',
      ...loopFacts(CHECKS_COUNTER, loops, rows),
    });
  }
  return edges.map((edge) => markWorkedOn(edge, stats)).sort((a, b) => boardPlace(a.from) - boardPlace(b.from));
}

/** A return is worked on when an attempt of the step it went to started after it. */
function markWorkedOn(edge: FlowView['returns'][number], stats: StepStatEntity[]): FlowView['returns'][number] {
  const { at } = edge;
  const workedOn =
    at !== undefined && stats.some((stat) => pipelineStepOf(stat.step) === edge.to && (stat.stepStartedAt ?? '') > at);
  return workedOn ? { ...edge, workedOn } : edge;
}

/** Where the phase that holds a step sits on the board; the lines nearest to implement come first. */
function boardPlace(step: string): number {
  return CONTRACT_PHASES.findIndex((phase) => PHASE_STEPS[phase].includes(step));
}

/** The name of a run: the first line of its prompt, which its brief head holds whole. */
export function runName(key: string, briefHead: string | null): string {
  const line = (briefHead ?? '').trim().split('\n')[0]?.slice(0, 120) ?? '';
  return line || key;
}
