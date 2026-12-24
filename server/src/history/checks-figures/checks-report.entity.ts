import { Column, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

/** The checks report of a repository, stored once with the event that sent it, and never computed on a read. */
@Entity('checks_reports')
@Index('IDX_checks_reports_backlog_key', ['backlogId', 'eventKey'], { unique: true })
export class ChecksReportEntity {
  @PrimaryGeneratedColumn()
  id!: number;

  @Column({ name: 'backlog_id', type: 'integer' })
  backlogId!: number;

  @Column({ type: 'text' })
  repository!: string;

  /** The key of the backlog event that carries the report. */
  @Column({ name: 'event_key', type: 'text' })
  eventKey!: string;

  /** The report as JSON. */
  @Column({ type: 'text' })
  report!: string;

  @Column({ name: 'created_at', type: 'text' })
  createdAt!: string;
}
