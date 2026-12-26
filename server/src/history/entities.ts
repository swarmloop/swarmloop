import {
  ConnectionEntity,
  HostAppEntity,
  IntegrationSecretEntity,
  UserSettingEntity,
} from './accounts/connection-entities';
import {
  BacklogEntity,
  BacklogEventEntity,
  DecisionEntity,
  MilestoneEntity,
  RequirementEntity,
} from './backlog/backlog.entities';
import { BacklogMessageEntity, BacklogMessageTotalEntity, BacklogTurnEntity } from './backlog/planner.entities';
import { CredentialCooldownEntity } from './waits/credential-cooldown.entity';
import { PersonEntity, PersonalTokenEntity } from './accounts/people-entities';
import { RemoteListEntity, RuntimeModelEntity } from './catalogs/tables';
import { RunEntity } from './runs/run.entity';
import { RunDependencyEntity } from './runs/dependencies/run-dependency.entity';
import { FlakyTestEntity } from './stats/flaky-test.entity';
import { ServerStallEntity, SlowRequestEntity } from './waits/server-stall.entities';
import { SessionEntity } from './accounts/session.entity';
import { RunWaitEntity } from './waits/run-wait.entity';
import { VisitStartEntity } from './visits/visit-start.entity';
import { StepStatEntity } from './stats/step-stat.entity';
import { AgentExchangeEntity } from './agent-calls/agent-exchange.entity';
import { AgentExchangeTextEntity } from './agent-calls/agent-exchange-text.entity';
import { AgentStepEntity } from './visits/agent-step.entity';
import { StepEventOutputEntity } from './documents/step-event-output.entity';
import { ServerSettingEntity } from './accounts/server-setting.entity';
import { FigureQuarterEntity } from './kept-figures/figure-quarter.entity';
import { KeptNeedEntity } from './stats/kept-need.entity';
import { FigureTotalEntity } from './kept-figures/figure-total.entity';
import { CiJobEntity } from './checks-figures/ci-job.entity';
import { ChecksReportEntity } from './checks-figures/checks-report.entity';
import { ChecksBaselineEntity } from './checks-figures/checks-baseline.entity';
import { ChecksPendingRunEntity } from './checks-figures/checks-pending-run.entity';
import { Column, Entity, Index, PrimaryColumn, PrimaryGeneratedColumn } from 'typeorm';

export { StepStatEntity } from './stats/step-stat.entity';
export { RunEntity } from './runs/run.entity';
export { AgentExchangeEntity } from './agent-calls/agent-exchange.entity';

@Entity('documents')
@Index('IDX_documents_step_stat_id', ['stepStatId'])
@Index('IDX_documents_run_id', ['runId'])
@Index('IDX_documents_run_kind_id', ['runId', 'kind', 'id'])
@Index('IDX_documents_stop_cleanup', ['runId', 'id'], { where: `"kind" = 'stop_cleanup'` })
export class DocumentEntity {
  @PrimaryGeneratedColumn()
  id!: number;

  @Column({ name: 'run_id', type: 'integer' })
  runId!: number;

  @Column({ name: 'step_stat_id', type: 'integer' })
  stepStatId!: number;

  @Column()
  kind!: string;

  @Column({ type: 'integer' })
  attempt!: number;

  @Column({ type: 'text' })
  body!: string;

  @Column()
  path!: string;

  /** Who wrote the document, for a later instruction; null for a document with no author. */
  @Column({ type: 'text', nullable: true })
  author!: string | null;

  /** JSON `{ generation, fingerprint }` of a gate: what the document was written for. Null when it is no gate. */
  @Column({ type: 'text', nullable: true })
  stamp!: string | null;

  @Column({ name: 'created_at' })
  createdAt!: string;
}

@Entity('resource_samples')
@Index('IDX_resource_samples_step_stat_id', ['stepStatId'])
export class ResourceSampleEntity {
  @PrimaryGeneratedColumn()
  id!: number;

  @Column({ name: 'step_stat_id', type: 'integer' })
  stepStatId!: number;

  @Column({ name: 'sampled_at' })
  sampledAt!: string;

  @Column({ name: 'cpu_percent', type: 'double precision' })
  cpuPercent!: number;

  @Column({ name: 'rss_bytes', type: 'integer' })
  rssBytes!: number;

  /** `agent`, `setup`, or the index of a check command. Null on a row from before sources: it was an agent. */
  @Column({ type: 'varchar', nullable: true })
  source!: string | null;
}

@Entity('loop_events')
@Index('IDX_loop_events_run_id', ['runId'])
export class LoopEventEntity {
  @PrimaryGeneratedColumn()
  id!: number;

  @Column({ name: 'run_id', type: 'integer' })
  runId!: number;

  @Column()
  counter!: string;

  @Column({ type: 'integer' })
  attempt!: number;

  @Column({ type: 'text' })
  reason!: string;

  /** JSON about the return: the failed commands of a checks return, the failed jobs of a pipeline return. Null on older rows. */
  @Column({ type: 'text', nullable: true })
  detail!: string | null;

  @Column({ name: 'created_at' })
  createdAt!: string;

  /** 1 once the row is counted into its run's returns. */
  @Column({ type: 'integer', default: 0 })
  kept!: number;
}

@Entity('checkouts')
export class CheckoutEntity {
  @PrimaryGeneratedColumn()
  id!: number;

  @Column({ unique: true })
  name!: string;

  @Column({ type: 'text' })
  path!: string;

  /** The origin url git shows for the checkout; null until stored, '' for a checkout with no origin remote. */
  @Column({ type: 'text', nullable: true })
  origin!: string | null;
}

@Entity('pastes')
@Index('IDX_pastes_run_key', ['runKey'])
export class PasteEntity {
  @PrimaryGeneratedColumn()
  id!: number;

  @Column({ name: 'run_key' })
  runKey!: string;

  @Column()
  url!: string;

  @Column({ type: 'text' })
  body!: string;
}

@Entity('flows')
@Index('IDX_flows_run_id', ['runId'])
export class FlowEntity {
  @PrimaryGeneratedColumn()
  id!: number;

  @Column({ name: 'run_id', type: 'integer' })
  runId!: number;

  @Column({ type: 'text' })
  phases!: string;

  @Column({ name: 'from_step', type: 'text', nullable: true })
  fromStep!: string | null;

  /** `rebase` marks a relaunch after a rebase. */
  @Column({ type: 'text', nullable: true })
  cause!: string | null;

  @Column({ name: 'created_at' })
  createdAt!: string;
}

@Entity('step_events')
@Index('IDX_step_events_run_seq', ['runId', 'seq'], { unique: true })
export class StepEventEntity {
  @PrimaryGeneratedColumn()
  id!: number;

  @Column({ name: 'run_id', type: 'integer' })
  runId!: number;

  @Column({ name: 'attempt_id' })
  attemptId!: string;

  @Column()
  step!: string;

  @Column({ type: 'integer' })
  seq!: number;

  @Column()
  kind!: string;

  @Column({ type: 'text' })
  payload!: string;

  @Column({ name: 'occurred_at' })
  occurredAt!: string;

  @Column({ name: 'recorded_at' })
  recordedAt!: string;
}

/** One command of a checks visit. The row exists from the start of the visit, so the window can show it waiting. */
@Entity('check_commands')
@Index('IDX_check_commands_run_id', ['runId'])
@Index('IDX_check_commands_attempt_id', ['attemptId'])
export class CheckCommandEntity {
  @PrimaryGeneratedColumn()
  id!: number;

  @Column({ name: 'run_id', type: 'integer' })
  runId!: number;

  /** The attempt of the checks visit, as on `step_stats`. */
  @Column({ name: 'attempt_id' })
  attemptId!: string;

  @Column()
  repo!: string;

  @Column({ type: 'text' })
  command!: string;

  /** The short name the checks list shows; null on rows from before names. */
  @Column({ type: 'varchar', nullable: true })
  name!: string | null;

  @Column({ name: 'command_index', type: 'integer' })
  commandIndex!: number;

  @Column()
  status!: string;

  @Column({ type: 'integer', default: 0 })
  skipped!: number;

  @Column({ name: 'started_at', type: 'varchar', nullable: true })
  startedAt!: string | null;

  @Column({ name: 'ended_at', type: 'varchar', nullable: true })
  endedAt!: string | null;

  @Column({ name: 'exit_code', type: 'integer', nullable: true })
  exitCode!: number | null;

  /** When the command was queued for a place; null on rows from before the figure. */
  @Column({ name: 'queued_at', type: 'varchar', nullable: true })
  queuedAt!: string | null;

  /** The cores the command's place held; null on rows from before the figure. */
  @Column({ type: 'integer', nullable: true })
  cores!: number | null;

  /** The cores held for the command's browser: 0 for a command that runs none, null on rows from before the figure. */
  @Column({ name: 'browser_cores', type: 'integer', nullable: true })
  browserCores!: number | null;
}

@Entity('commands')
@Index('IDX_commands_run_idempotency', ['runId', 'idempotencyKey'], { unique: true })
@Index('IDX_commands_scope_idempotency', ['scope', 'idempotencyKey'], { unique: true })
@Index('IDX_commands_run_state', ['runId', 'state'])
@Index('IDX_commands_accepted', ['createdAt'], { where: `"state" = 'accepted'` })
@Index('IDX_commands_executing', ['createdAt'], { where: `"state" = 'executing'` })
@Index('IDX_commands_stops', ['runId'], { where: `"type" = 'stop' AND "state" IN ('accepted', 'executing')` })
export class CommandEntity {
  @PrimaryColumn()
  id!: string;

  /** The run the command is asked of; null for a command of no run, which has a scope. */
  @Column({ name: 'run_id', type: 'integer', nullable: true })
  runId!: number | null;

  /** What a command of no run is for, such as `repositories:<login>`; null for a run command. */
  @Column({ type: 'text', nullable: true })
  scope!: string | null;

  @Column()
  type!: string;

  @Column({ type: 'text' })
  payload!: string;

  @Column({ name: 'idempotency_key', type: 'text', nullable: true })
  idempotencyKey!: string | null;

  @Column({ name: 'expected_revision', type: 'integer', nullable: true })
  expectedRevision!: number | null;

  /** The login of the person whose submit named one; null for the server's own commands. */
  @Column({ type: 'text', nullable: true })
  actor!: string | null;

  @Column()
  state!: string;

  @Column({ type: 'text', nullable: true })
  result!: string | null;

  @Column({ name: 'created_at' })
  createdAt!: string;

  @Column({ name: 'updated_at' })
  updatedAt!: string;
}

export const entities = [
  RunEntity,
  RunDependencyEntity,
  DocumentEntity,
  StepStatEntity,
  ResourceSampleEntity,
  AgentExchangeEntity,
  AgentExchangeTextEntity,
  LoopEventEntity,
  PasteEntity,
  CheckoutEntity,
  FlowEntity,
  StepEventEntity,
  CheckCommandEntity,
  CommandEntity,
  FlakyTestEntity,
  SessionEntity,
  HostAppEntity,
  ConnectionEntity,
  UserSettingEntity,
  IntegrationSecretEntity,
  CredentialCooldownEntity,
  BacklogEntity,
  MilestoneEntity,
  RequirementEntity,
  DecisionEntity,
  BacklogEventEntity,
  BacklogMessageEntity,
  BacklogMessageTotalEntity,
  BacklogTurnEntity,
  PersonEntity,
  PersonalTokenEntity,
  ServerStallEntity,
  RunWaitEntity,
  SlowRequestEntity,
  VisitStartEntity,
  RuntimeModelEntity,
  RemoteListEntity,
  AgentStepEntity,
  StepEventOutputEntity,
  ServerSettingEntity,
  FigureQuarterEntity,
  FigureTotalEntity,
  CiJobEntity,
  ChecksReportEntity,
  ChecksBaselineEntity,
  ChecksPendingRunEntity,
  KeptNeedEntity,
];
