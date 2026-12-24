import { DataSource } from 'typeorm';
import type { MilestoneStatus } from '../../contract/backlog/backlog';
import type { TestingModule } from '@nestjs/testing';
import type { Clock } from '../../core/clock';
import { FakeClock } from '../../core/fake-clock.spec-helpers';
import { AgentCallRepository } from '../../history/agent-calls/agent-call.repository';
import { seedCall, seedTurnCall } from '../../history/agent-calls/agent-call.spec-helpers';
import { BacklogRepository } from '../../history/backlog/backlog.repository';
import { BacklogTurnEntity } from '../../history/backlog/planner.entities';
import { LoopEventEntity, RunEntity, StepStatEntity } from '../../history/entities';
import { FigureReads } from '../../history/kept-figures/figure-reads';
import { FactsRepository } from '../../history/stats/facts.repository';
import { StatsRepository } from '../../history/stats/stats.repository';
import { taskFiguresOn } from '../../pipeline/backlog/queries.spec-helpers';
import type { ReadinessItem } from '../../contract/views/readiness';
import { BacklogSummaryReads } from '../../history/backlog/summary-reads';
import type { ReadinessService } from '../../readiness/readiness.service';
import { AllTimeFactsService } from './all-time-facts';
import { OverviewService } from './overview.service';
import { BacklogFacts, type BacklogFactsRead } from './scopes/backlog-facts';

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
  state?: string;
  stateReason?: string;
  task?: { backlogId: number; milestoneId: number; slug: string; position: number; depends?: string[] };
}

/** Stores a run as the server leaves it: finished and merged, working, or planned. */
export async function seedRun(data: DataSource, seed: Seed): Promise<RunEntity> {
  return data.getRepository(RunEntity).save({
    key: seed.key,
    title: `Title of ${seed.key}`,
    status: seed.mergedAt ? 'done' : 'running',
    currentStep: seed.mergedAt ? 'done' : 'implement',
    runtime: 'claude',
    codeHost: '',
    createdAt: seed.createdAt,
    updatedAt: seed.mergedAt ?? seed.createdAt,
    doneAt: seed.mergedAt ?? null,
    state: seed.state ?? (seed.mergedAt ? 'done' : 'working'),
    stateReason: seed.stateReason ?? null,
    mergeOutcome: seed.mergedAt ? MERGED_AT(seed.mergedAt) : null,
    parentRunId: seed.parent ?? null,
    ...(seed.task && {
      backlogId: seed.task.backlogId,
      milestoneId: seed.task.milestoneId,
      taskId: seed.task.slug,
      position: seed.task.position,
      dependsRefs: JSON.stringify(seed.task.depends ?? []),
    }),
  } as Partial<RunEntity>);
}

/** A planned run: a backlog task that has not started. */
export function plannedSeed(seed: Pick<Seed, 'key' | 'createdAt' | 'task'>): Seed {
  return { ...seed, state: 'waiting', stateReason: NOT_STARTED };
}

/** One finished step of a run that cost `usd`, with the call of the log that holds it. */
export async function spend(
  app: TestingModule,
  run: RunEntity,
  usd: number,
  finishedAt: string,
  step = 'implement',
): Promise<void> {
  const stat = await app
    .get(DataSource)
    .getRepository(StepStatEntity)
    .save({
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
  // The visit writer keeps the run's active time with the step row.
  await app.get(DataSource).getRepository(RunEntity).increment({ id: run.id }, 'activeMs', 60_000);
}

/** A return the run recorded at a time. */
export async function sendBack(app: TestingModule, run: RunEntity, counter: string, at: string): Promise<void> {
  await app
    .get(DataSource)
    .getRepository(LoopEventEntity)
    .save({ runId: run.id, counter, attempt: 1, reason: 'why', createdAt: at } as LoopEventEntity);
}

/** A backlog planner turn of a milestone that ended at `finishedAt`; its `usd` is paid through the call writer, which keeps it in the figures. */
export async function seedTurn(
  app: TestingModule,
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
}

/** A backlog with one active milestone, number 1. */
export async function seedMilestone(
  app: TestingModule,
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
  app: TestingModule,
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

const ALL_TIME = new WeakMap<TestingModule, AllTimeFactsService>();

/** The backlog facts of a server with no backlog. */
export const NO_BACKLOGS: BacklogFactsRead = {
  backlogs: [],
  milestones: [],
  mainEvents: [],
  lastMerges: [],
  readiness: [],
  etas: new Map(),
  costs: new Map(),
};

/** The backlog facts over the app's repositories; `readiness` is the report the readiness service gives, with no docker to ask. */
export function backlogFactsOn(app: TestingModule, clock: Clock, readiness: ReadinessItem[] = []): BacklogFacts {
  const report = { report: async () => ({ items: readiness, checkedAt: null }) } as unknown as ReadinessService;
  return new BacklogFacts(
    app.get(BacklogRepository),
    app.get(BacklogSummaryReads),
    taskFiguresOn(app, clock),
    report,
    app.get(FigureReads),
  );
}

/** The Overview service over the app's repositories, with a clock that stands at `NOW`; one app keeps one set of all-time figures. */
export function overviewOn(app: TestingModule, readiness: ReadinessItem[] = []): OverviewService {
  const clock: Clock = new FakeClock(NOW);
  const allTime = ALL_TIME.get(app) ?? new AllTimeFactsService(app.get(FactsRepository));
  ALL_TIME.set(app, allTime);
  const facts = backlogFactsOn(app, clock, readiness);
  return new OverviewService(clock, app.get(StatsRepository), allTime, facts);
}
