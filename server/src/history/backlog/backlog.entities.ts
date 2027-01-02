import { Column, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

/** A backlog: the project. Its repositories are a JSON array of names. */
@Entity('backlogs')
@Index('IDX_backlogs_name', ['name'], { unique: true })
export class BacklogEntity {
  @PrimaryGeneratedColumn()
  id!: number;

  @Column({ type: 'text' })
  name!: string;

  @Column({ type: 'text' })
  owner!: string;

  @Column({ type: 'text' })
  repositories!: string;

  /** The names of the read-only repositories, a JSON array; a name not in it is written. */
  @Column({ name: 'read_only', type: 'text', default: '[]' })
  readOnly!: string;

  @Column({ name: 'merge_mode', type: 'text' })
  mergeMode!: string;

  @Column({ type: 'boolean', default: false })
  paused!: boolean;

  @Column({ name: 'created_at', type: 'text' })
  createdAt!: string;

  /** When the backlog, one of its runs or one of its milestones last changed; null on a row written before it was kept. */
  @Column({ name: 'changed_at', type: 'text', nullable: true })
  changedAt!: string | null;

  /** When the newest message of the planner chat was written; null while there is none. */
  @Column({ name: 'last_message_at', type: 'text', nullable: true })
  lastMessageAt!: string | null;

  /** The highest milestone number the backlog gave; only `claimMilestoneNumber` writes it, so no save puts an older one back. */
  @Column({ name: 'last_milestone_number', type: 'bigint', default: 0, insert: false, update: false, select: false })
  lastMilestoneNumber?: string;

  /** Set when the owner deletes the backlog: the reads hide it and its removal runs. Only `markDeleting` writes it. */
  @Column({ type: 'boolean', default: false, insert: false, update: false, select: false })
  deleting!: boolean;
}

@Entity('backlog_milestones')
@Index('IDX_backlog_milestones_backlog_number', ['backlogId', 'number'], { unique: true })
export class MilestoneEntity {
  @PrimaryGeneratedColumn()
  id!: number;

  @Column({ name: 'backlog_id', type: 'integer' })
  backlogId!: number;

  @Column({ type: 'integer' })
  number!: number;

  @Column({ type: 'text' })
  title!: string;

  @Column({ type: 'text' })
  goal!: string;

  @Column({ type: 'text' })
  status!: string;

  @Column({ name: 'queued_after_id', type: 'integer', nullable: true })
  queuedAfterId!: number | null;

  /** The turn of the planner that proposed the milestone; null for one a person made on the page. Set once, never written back. */
  @Column({ name: 'proposed_turn', type: 'text', nullable: true, update: false })
  proposedTurn?: string | null;

  /** Names the last time a task joined the milestone. Only `saveTaskRun` writes it, so no save puts an older one back. */
  @Column({ name: 'work_mark', type: 'text', nullable: true, insert: false, update: false })
  workMark?: string | null;

  @Column({ name: 'created_at', type: 'text' })
  createdAt!: string;
}

/** A decision of a backlog. A line that holds has a speaker and no end; an old line has no speaker and no end; an ended one has both. */
@Entity('backlog_decisions')
@Index('IDX_backlog_decisions_backlog_id', ['backlogId', 'id'])
@Index('IDX_backlog_decisions_holding', ['backlogId', 'id'], { where: `"ended_at" IS NULL AND "said_by" IS NOT NULL` })
@Index('IDX_backlog_decisions_old', ['backlogId', 'id'], { where: `"ended_at" IS NULL AND "said_by" IS NULL` })
export class DecisionEntity {
  @PrimaryGeneratedColumn()
  id!: number;

  @Column({ name: 'backlog_id', type: 'integer' })
  backlogId!: number;

  @Column({ type: 'text' })
  text!: string;

  @Column({ type: 'text' })
  who!: string;

  @Column({ name: 'created_at', type: 'text' })
  createdAt!: string;

  /** The milestone whose acceptance ends the line; null when it holds until it is replaced. */
  @Column({ type: 'integer', nullable: true })
  milestone!: number | null;

  /** Who said it: the person, the planner; null for a line written before speakers were kept. */
  @Column({ name: 'said_by', type: 'text', nullable: true })
  saidBy!: 'person' | 'planner' | null;

  @Column({ name: 'ended_at', type: 'text', nullable: true })
  endedAt!: string | null;

  @Column({ name: 'end_reason', type: 'text', nullable: true })
  endReason!: string | null;
}

/** An event of a backlog, written once per key. Facts are a JSON map. The turn is empty until a planner handles it. */
@Entity('backlog_events')
@Index('IDX_backlog_events_backlog_key', ['backlogId', 'eventKey'], { unique: true })
@Index('IDX_backlog_events_backlog_turn', ['backlogId', 'turn'])
@Index('IDX_backlog_events_waiting', ['backlogId'], { where: `"turn" IS NULL AND "kind" <> 'action'` })
@Index('IDX_backlog_events_main', ['backlogId', 'id'], { where: `"kind" IN ('main-red', 'main-green')` })
export class BacklogEventEntity {
  @PrimaryGeneratedColumn()
  id!: number;

  @Column({ name: 'backlog_id', type: 'integer' })
  backlogId!: number;

  @Column({ name: 'event_key', type: 'text' })
  eventKey!: string;

  @Column({ type: 'text' })
  kind!: string;

  @Column({ type: 'text' })
  facts!: string;

  @Column({ type: 'text', nullable: true })
  turn!: string | null;

  @Column({ name: 'created_at', type: 'text' })
  createdAt!: string;
}
