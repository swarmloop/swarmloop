import { Column, Entity, Index, PrimaryColumn, PrimaryGeneratedColumn } from 'typeorm';

/** A message of the conversation with a backlog's planner, written once per key. The turn is empty while it waits. */
@Entity('backlog_messages')
@Index('IDX_backlog_messages_backlog_key', ['backlogId', 'messageKey'], { unique: true })
@Index('IDX_backlog_messages_waiting', ['backlogId'], { where: `"turn" IS NULL AND "author" = 'person'` })
@Index('IDX_backlog_messages_person_turn', ['backlogId', 'turn'], {
  where: `"author" = 'person' AND "turn" IS NOT NULL`,
})
@Index('IDX_backlog_messages_person_created', ['backlogId', 'createdAt'], {
  where: `"author" = 'person' AND "turn" IS NOT NULL`,
})
export class BacklogMessageEntity {
  @PrimaryGeneratedColumn()
  id!: number;

  @Column({ name: 'backlog_id', type: 'integer' })
  backlogId!: number;

  @Column({ name: 'message_key', type: 'text' })
  messageKey!: string;

  @Column({ type: 'text' })
  author!: string;

  @Column({ type: 'text', default: 'message' })
  kind!: string;

  @Column({ type: 'text' })
  text!: string;

  @Column({ type: 'integer', nullable: true })
  /** No longer written: a milestone is not offered any more. The column stays, as schema changes are additive. */
  proposes?: number | null;

  @Column({ type: 'text', nullable: true })
  turn!: string | null;

  @Column({ type: 'text', default: '[]' })
  attachments!: string;

  @Column({ type: 'text', default: '[]' })
  offers!: string;

  @Column({ name: 'created_at', type: 'text' })
  createdAt!: string;
}

/** How many messages a backlog's planner chat holds, kept so the chat answer never counts them. Only `changeMessageTotal` writes it. */
@Entity('backlog_message_totals')
export class BacklogMessageTotalEntity {
  @PrimaryColumn({ name: 'backlog_id', type: 'integer' })
  backlogId!: number;

  @Column({ type: 'integer', default: 0 })
  total!: number;
}

/** A turn of a backlog's planner, found by its key. */
@Entity('backlog_turns')
@Index('IDX_backlog_turns_turn_key', ['turnKey'], { unique: true })
@Index('IDX_backlog_turns_backlog_milestone_usd', ['backlogId', 'milestoneId', 'usd'])
@Index('IDX_backlog_turns_open', ['backlogId', 'turnKey'], { where: `"status" <> 'done'` })
export class BacklogTurnEntity {
  @PrimaryGeneratedColumn()
  id!: number;

  @Column({ name: 'backlog_id', type: 'integer' })
  backlogId!: number;

  @Column({ name: 'turn_key', type: 'text' })
  turnKey!: string;

  @Column({ type: 'text' })
  status!: string;

  @Column({ type: 'text', default: '' })
  reason!: string;

  @Column({ name: 'next_try_at', type: 'text', nullable: true })
  nextTryAt!: string | null;

  @Column({ type: 'text', default: '' })
  runtime!: string;

  @Column({ type: 'text', default: '' })
  model!: string;

  @Column({ type: 'text', nullable: true })
  effort!: string | null;

  @Column({ name: 'tokens_in', type: 'integer', default: 0 })
  tokensIn!: number;

  @Column({ name: 'tokens_out', type: 'integer', default: 0 })
  tokensOut!: number;

  @Column({ type: 'double precision', default: 0 })
  usd!: number;

  @Column({ name: 'duration_ms', type: 'integer', default: 0 })
  durationMs!: number;

  /** The path of the transcript an older turn stored. No turn stores one now; the column stays because migrations are additive. */
  @Column({ type: 'text', default: '' })
  transcript!: string;

  /** What the planner chat had seen of the backlog when this turn was answered; the text is the prompt builder's own. Null until a turn sets it. */
  @Column({ name: 'seen_state', type: 'text', nullable: true })
  seenState!: string | null;

  /** The milestone that was active when the turn's row was first saved. Null when none was. */
  @Column({ name: 'milestone_id', type: 'integer', nullable: true })
  milestoneId!: number | null;

  /** When the turn's last launch ended. Null for a turn saved before this column. */
  @Column({ name: 'finished_at', type: 'text', nullable: true })
  finishedAt!: string | null;

  /** The digest of the brief the turn's agent started on, written by the door; null on a turn that never launched. */
  @Column({ name: 'input_digest', type: 'text', nullable: true })
  inputDigest!: string | null;

  @Column({ name: 'created_at', type: 'text' })
  createdAt!: string;
}
