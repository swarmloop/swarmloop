import { Column, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

/** What a repository's next checks report is compared with, one row per backlog and repository. */
@Entity('checks_baselines')
@Index('IDX_checks_baselines_backlog_repository', ['backlogId', 'repository'], { unique: true })
export class ChecksBaselineEntity {
  @PrimaryGeneratedColumn()
  id!: number;

  @Column({ name: 'backlog_id', type: 'integer' })
  backlogId!: number;

  @Column({ type: 'text' })
  repository!: string;

  /** The lowest median of checks and CI minutes, in milliseconds, since the last tuning task merged. */
  @Column({ name: 'lowest_ms', type: 'integer', nullable: true })
  lowestMs!: number | null;

  /** The slug of the last merged tuning task. */
  @Column({ name: 'since_task', type: 'text', nullable: true })
  sinceTask!: string | null;

  /** The key of the last finished run the baseline took in. */
  @Column({ name: 'last_run_key', type: 'text', nullable: true })
  lastRunKey!: string | null;

  /** The key of the slower event sent since `lowestMs` was set. */
  @Column({ name: 'slower_key', type: 'text', nullable: true })
  slowerKey!: string | null;

  @Column({ name: 'updated_at', type: 'text' })
  updatedAt!: string;
}
