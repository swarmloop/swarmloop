import { DataSource } from 'typeorm';
import type { MilestoneStatus } from '../../contract/backlog/backlog';
import type { TestingModule } from '@nestjs/testing';
import type { Clock } from '../../core/clock';
import { FakeClock } from '../../core/fake-clock.spec-helpers';
import { AgentCallRepository } from '../../history/agent-calls/agent-call.repository';
import { seedCall, seedTurnCall } from '../../history/agent-calls/agent-call.spec-helpers';
import { BacklogRepository } from '../../history/backlog/backlog.repository';
import { EventRepository } from '../../history/documents/event.repository';
import { BacklogTurnEntity } from '../../history/backlog/planner.entities';
import { LoopEventEntity, RunEntity, StepStatEntity } from '../../history/entities';
import { FigureReads } from '../../history/kept-figures/figure-reads';
import { UnitReads } from '../../history/kept-figures/units/unit-reads';
import { addToQuarter, NO_SPLIT, PLANNER_STEP } from '../../history/kept-figures/figure-writes';
import { addOutcomeChange } from '../../history/kept-figures/run-outcome';
import { keepVisitFigures } from '../../history/kept-figures/visit-sums';
import { taskFiguresOn } from '../../pipeline/backlog/queries.spec-helpers';
import type { ReadinessItem } from '../../contract/views/readiness';
import { BacklogSummaryReads } from '../../history/backlog/summary-reads';
import type { ReadinessService } from '../../readiness/readiness.service';
import { AllTimeFactsService } from './all-time-facts';
import { OverviewService } from './overview.service';
import { BacklogFacts, type BacklogFactsRead } from './scopes/backlog-facts';

/** What the seeds need of an app: a booted testing module or a test app's application. */
export type SeedApp = Pick<TestingModule, 'get'>;

/** 12:30 on 2026-11-10 in Warsaw in winter (tz -60). */
export const NOW = Date.parse('2026-11-10T11:30:00.000Z');
export const WARSAW = -60;

const MERGED_AT = (at: string): string => JSON.stringify({ merged: { repo: { sha: 'abc', by: 'ada', at } } });
const NOT_STARTED = JSON.stringify({ code: 'NOT_STARTED', message: 'Waits' });

interface Seed {
  key: string;
  createdAt: string;
  /** The merge time: the run is done with a merged outcome. */
  mergedAt?: string;
  parent?: number;
  /** The merge is kept later by `keepMerge`, once the run's subtasks are stored: an epic is a run with subtasks when it ends. */
  keepLater?: boolean;
  state?: string;
  stateReason?: string;
  task?: { backlogId: number; milestoneId: number; slug: string; position: number; depends?: string[] };
}

/** What a run's outcome columns held before it ended: the figures its ending adds are added against it. */
const OPEN_RUN = {
  status: 'running',
  state: 'working',
  mergeOutcome: null,
  doneAt: null,
  endedAt: null,
  requirementsMet: null,
  requirementsTotal: null,
};

/** Stores a run as the server leaves it: finished and merged, working, or planned; a merge is kept as its writer keeps it. */
export async function seedRun(data: DataSource, seed: Seed): Promise<RunEntity> {
  // A merge kept later is stored when it is kept: until then the run is open, and what it spends counts as an open run's.
  const merged = seed.mergedAt && !seed.keepLater ? seed.mergedAt : undefined;
  const run = await data.getRepository(RunEntity).save({
    key: seed.key,
    title: `Title of ${seed.key}`,
    status: merged ? 'done' : 'running',
    currentStep: merged ? 'done' : 'implement',
    runtime: 'claude',
    codeHost: '',
    createdAt: seed.createdAt,
    updatedAt: merged ?? seed.createdAt,
    doneAt: merged ?? null,
    state: seed.state ?? (merged ? 'done' : 'working'),
    stateReason: seed.stateReason ?? null,
    mergeOutcome: merged ? MERGED_AT(merged) : null,
    parentRunId: seed.parent ?? null,
    ...(seed.task && {
      backlogId: seed.task.backlogId,
      milestoneId: seed.task.milestoneId,
      taskId: seed.task.slug,
      position: seed.task.position,
      dependsRefs: JSON.stringify(seed.task.depends ?? []),
    }),
  } as Partial<RunEntity>);
  if (seed.mergedAt && seed.keepLater) later.set(run.id, seed.mergedAt);
  if (merged) await keepMerge(data, run);
  return run;
}

/** The merge times of the runs seeded with `keepLater`, by run id. */
const later = new Map<number, string>();

/** Merges a run seeded with `keepLater`, and keeps what the merge of a stored run adds to the figures, as the writer of its ending keeps it. */
export function keepMerge(data: DataSource, run: RunEntity): Promise<void> {
  return data.transaction(async (manager) => {
    const mergedAt = later.get(run.id);
    if (mergedAt) {
      await manager.getRepository(RunEntity).update(run.id, {
        status: 'done',
        currentStep: 'done',
        updatedAt: mergedAt,
        doneAt: mergedAt,
        state: 'done',
        mergeOutcome: MERGED_AT(mergedAt),
      });
      later.delete(run.id);
    }
    await addOutcomeChange(manager, run.id, OPEN_RUN);
  });
}

/** A planned run: a backlog task that has not started. */
export function plannedSeed(seed: Pick<Seed, 'key' | 'createdAt' | 'task'>): Seed {
  return { ...seed, state: 'waiting', stateReason: NOT_STARTED };
}

/** One finished step of a run that cost `usd`, with the call of the log that holds it; the visit writer keeps its figures. */
export async function spend(
  app: SeedApp,
  run: RunEntity,
  usd: number,
  finishedAt: string,
  step = 'implement',
): Promise<void> {
  const data = app.get(DataSource);
  const stat = await data.getRepository(StepStatEntity).save({
    runId: run.id,
    step,
    attempt: 1,
    model: 'm',
    startedAt: finishedAt,
    finishedAt,
    durationMs: 60_000,
    status: 'done',
    usd,
  } as Partial<StepStatEntity>);
  await seedCall(app.get(AgentCallRepository), { runKey: run.key, statId: stat.id, usd });
  await data.transaction((manager) => keepVisitFigures(manager, stat));
}

/** A return the run recorded at a time, written by the loop writer, which keeps its figures. */
export async function sendBack(
  app: SeedApp,
  run: RunEntity,
  counter: string,
  at: string,
  reason = 'why',
): Promise<void> {
  const data = app.get(DataSource);
  const events = new EventRepository(new FakeClock(Date.parse(at)), data.getRepository(LoopEventEntity), data);
  await events.recordLoop(run, counter, 1, reason);
}

/** A backlog planner turn of a milestone that ended at `finishedAt`; its `usd` is paid through the call writer, and kept in its quarter as the end of a launch keeps it. */
export async function seedTurn(
  app: SeedApp,
  turn: { backlogId: number; milestoneId: number; usd: number; finishedAt: string },
): Promise<void> {
  await app
    .get(DataSource)
    .getRepository(BacklogTurnEntity)
    .insert({
      backlogId: turn.backlogId,
      milestoneId: turn.milestoneId,
      turnKey: `turn-${turn.finishedAt}`,
      status: 'done',
      runtime: 'claude',
      model: 'm',
      usd: 0,
      finishedAt: turn.finishedAt,
      createdAt: turn.finishedAt,
    });
  if (turn.usd > 0)
    await seedTurnCall(app.get(AgentCallRepository), { turnKey: `turn-${turn.finishedAt}`, usd: turn.usd });
  const split = {
    ...NO_SPLIT,
    backlogId: turn.backlogId,
    milestoneId: turn.milestoneId,
    step: PLANNER_STEP,
    runtime: 'claude',
    model: 'm',
  };
  await app.get(DataSource).transaction((manager) => addToQuarter(manager, turn.finishedAt, split, { usd: turn.usd }));
}

/** A backlog with one active milestone, number 1. */
export async function seedMilestone(
  app: SeedApp,
  { name = 'shop', repositories = ['repo'] }: { name?: string; repositories?: string[] } = {},
): Promise<{ backlogId: number; milestoneId: number }> {
  const backlog = await app.get(BacklogRepository).saveBacklog({
    name,
    owner: 'ada',
    repositories,
    mergeMode: 'green',
    paused: false,
    createdAt: '2026-11-01T00:00:00.000Z',
  });
  const backlogId = backlog.id as number;
  return { backlogId, milestoneId: await seedMilestoneOf(app, backlogId, 1, 'active') };
}

/** Another milestone of a backlog; the first one's title is Checkout and the others' are by number. */
export async function seedMilestoneOf(
  app: SeedApp,
  backlogId: number,
  number: number,
  status: MilestoneStatus,
): Promise<number> {
  const milestone = await app.get(BacklogRepository).saveMilestone({
    backlogId,
    number,
    title: number === 1 ? 'Checkout' : `Milestone ${number}`,
    goal: `The goal of milestone ${number}, word for word.`,
    status,
    createdAt: '2026-11-01T00:00:00.000Z',
  });
  return milestone.id as number;
}

/** The backlog facts of a server with no backlog. */
export const NO_BACKLOGS: BacklogFactsRead = {
  backlogs: [],
  milestones: [],
  mainEvents: [],
  lastMerges: [],
  readiness: [],
  etas: new Map(),
  costs: new Map(),
  tasks: [],
};

/** The backlog facts over the app's repositories; `readiness` is the report the readiness service gives, with no docker to ask. */
export function backlogFactsOn(app: TestingModule, clock: Clock, readiness: ReadinessItem[] = []): BacklogFacts {
  const report = { report: async () => ({ items: readiness, changedAt: null }) } as unknown as ReadinessService;
  return new BacklogFacts(
    app.get(BacklogRepository),
    app.get(BacklogSummaryReads),
    taskFiguresOn(app, clock),
    report,
    app.get(FigureReads),
    app.get(UnitReads),
  );
}

/** The Overview service over the app's repositories, with a clock that stands at `NOW`. */
export function overviewOn(app: TestingModule, readiness: ReadinessItem[] = []): OverviewService {
  const clock: Clock = new FakeClock(NOW);
  const facts = backlogFactsOn(app, clock, readiness);
  return new OverviewService(
    clock,
    app.get(FigureReads),
    app.get(UnitReads),
    new AllTimeFactsService(app.get(FigureReads)),
    facts,
  );
}
