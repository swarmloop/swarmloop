import { Column, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

/** One job of a run's finished CI, kept with the run when the pipeline step reads the CI. A job is kept once. */
@Entity('ci_jobs')
@Index('IDX_ci_jobs_run_project_job', ['runId', 'project', 'jobId'], { unique: true })
export class CiJobEntity {
  @PrimaryGeneratedColumn()
  id!: number;

  @Column({ name: 'run_id', type: 'integer' })
  runId!: number;

  /** The run's repository folder, as `check_commands.repo` names it. */
  @Column({ type: 'text' })
  repository!: string;

  /** The code host's project the job ran in. */
  @Column({ type: 'text' })
  project!: string;

  @Column({ type: 'text' })
  sha!: string;

  @Column({ name: 'pipeline_id', type: 'integer' })
  pipelineId!: number;

  /** The attempt of the commit's CI the job belongs to; null where the host gives none. */
  @Column({ type: 'integer', nullable: true })
  attempt!: number | null;

  /** The id `readJobTrace` takes. */
  @Column({ name: 'job_id', type: 'integer' })
  jobId!: number;

  @Column({ type: 'text' })
  name!: string;

  @Column({ type: 'text' })
  result!: string;

  @Column({ name: 'duration_ms', type: 'integer' })
  durationMs!: number;

  /** The time the job waited for a runner; null where the host gives none. */
  @Column({ name: 'queued_ms', type: 'integer', nullable: true })
  queuedMs!: number | null;

  @Column({ name: 'started_at', type: 'text', nullable: true })
  startedAt!: string | null;

  @Column({ name: 'ended_at', type: 'text', nullable: true })
  endedAt!: string | null;

  /** The job's steps as JSON `[{ name, ms, setUp, result }]`; null where the host lists none. */
  @Column({ type: 'text', nullable: true })
  steps!: string | null;

  @Column({ name: 'created_at', type: 'text' })
  createdAt!: string;
}
