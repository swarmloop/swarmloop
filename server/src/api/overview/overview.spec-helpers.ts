import { DataSource } from 'typeorm';
import type { TestingModule } from '@nestjs/testing';
import type { Clock } from '../../core/clock';
import { FakeClock } from '../../core/fake-clock.spec-helpers';
import { AgentCallRepository } from '../../history/agent-calls/agent-call.repository';
import { seedCall } from '../../history/agent-calls/agent-call.spec-helpers';
import { BacklogRepository } from '../../history/backlog/backlog.repository';
import { BacklogTurnEntity } from '../../history/backlog/planner.entities';
import { LoopEventEntity, RunEntity, StepStatEntity } from '../../history/entities';
import { RunRepository } from '../../history/runs/run.repository';
import { FactsRepository } from '../../history/stats/facts.repository';
import { StatsRepository } from '../../history/stats/stats.repository';
import { AllTimeFactsService } from './all-time-facts';
import { OverviewService } from './overview.service';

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
    } as Partial<StepStatEntity>);
  await seedCall(app.get(AgentCallRepository), { runKey: run.key, statId: stat.id, usd });
}

/** A return the run recorded at a time. */
export async function sendBack(app: TestingModule, run: RunEntity, counter: string, at: string): Promise<void> {
  await app
    .get(DataSource)
    .getRepository(LoopEventEntity)
    .save({ runId: run.id, counter, attempt: 1, reason: 'why', createdAt: at } as LoopEventEntity);
}

/** A backlog planner turn that cost `usd` and ended at `finishedAt`, of a milestone. */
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
      usd: turn.usd,
      finishedAt: turn.finishedAt,
      createdAt: turn.finishedAt,
    });
}

/** A backlog with one active milestone. */
export async function seedMilestone(app: TestingModule): Promise<{ backlogId: number; milestoneId: number }> {
  const backlogs = app.get(BacklogRepository);
  const at = '2026-11-01T00:00:00.000Z';
  const backlog = await backlogs.saveBacklog({
    name: 'shop',
    owner: 'ada',
    repositories: ['repo'],
    mergeMode: 'green',
    paused: false,
    createdAt: at,
  });
  const milestone = await backlogs.saveMilestone({
    backlogId: backlog.id as number,
    number: 1,
    title: 'Checkout',
    goal: '',
    status: 'active',
    createdAt: at,
  });
  return { backlogId: backlog.id as number, milestoneId: milestone.id as number };
}

const ALL_TIME = new WeakMap<TestingModule, AllTimeFactsService>();

/** The Overview service over the app's repositories, with a clock that stands at `NOW`; one app keeps one set of all-time figures. */
export function overviewOn(app: TestingModule): OverviewService {
  const clock: Clock = new FakeClock(NOW);
  const allTime = ALL_TIME.get(app) ?? new AllTimeFactsService(app.get(FactsRepository), app.get(RunRepository));
  ALL_TIME.set(app, allTime);
  return new OverviewService(clock, app.get(StatsRepository), allTime, app.get(RunRepository));
}
