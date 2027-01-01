import { Column, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

@Entity('step_stats')
@Index('IDX_step_stats_run_id', ['runId'])
@Index('IDX_step_stats_attempt_id', ['attemptId'], { unique: true, where: '"attempt_id" IS NOT NULL' })
@Index('IDX_step_stats_open', ['runId', 'step'], { unique: true, where: '"finished_at" IS NULL' })
@Index('IDX_step_stats_running', ['runId'], { where: `"finished_at" IS NULL AND "status" = 'running'` })
export class StepStatEntity {
  @PrimaryGeneratedColumn()
  id!: number;

  @Column({ name: 'run_id', type: 'integer' })
  runId!: number;

  @Column()
  step!: string;

  /** Empty on an open row, which holds only a status until its visit ends. */
  @Column({ type: 'integer', nullable: true })
  attempt!: number;

  @Column({ type: 'text', nullable: true })
  runtime!: string | null;

  @Column({ type: 'text', nullable: true })
  model!: string | null;

  /** The effort the agent ran with. Null when it ran at its runtime's default. */
  @Column({ type: 'text', nullable: true })
  effort!: string | null;

  /** Why the effort is what it is, such as `epic` when the epic setting raised it. */
  @Column({ name: 'effort_note', type: 'text', nullable: true })
  effortNote!: string | null;

  @Column({ type: 'text', nullable: true })
  mode!: string | null;

  @Column({ name: 'started_at', nullable: true })
  startedAt!: string;

  @Column({ name: 'step_started_at', type: 'text', nullable: true })
  stepStartedAt!: string | null;

  @Column({ name: 'attempt_id', type: 'text', nullable: true })
  attemptId!: string | null;

  /** Empty on an open row; a row with a finish time is a visit. */
  @Column({ name: 'finished_at', nullable: true })
  finishedAt!: string;

  @Column({ name: 'duration_ms', type: 'integer', nullable: true })
  durationMs!: number;

  @Column()
  status!: string;

  @Column({ name: 'exit_code', type: 'integer', nullable: true })
  exitCode!: number | null;

  @Column({ name: 'kill_reason', type: 'text', nullable: true })
  killReason!: string | null;

  /** The code of why the step ended as it did, when its end has one: a wait, a stop or a failure. Null for any other visit. */
  @Column({ name: 'reason_code', type: 'text', nullable: true })
  reasonCode!: string | null;

  /** JSON map of project to the content tree a checks visit ran on. Null for any other visit. */
  @Column({ name: 'checked_commits', type: 'text', nullable: true })
  checkedCommits!: string | null;

  @Column({ name: 'tokens_in', type: 'integer', default: 0 })
  tokensIn!: number;

  @Column({ name: 'tokens_out', type: 'integer', default: 0 })
  tokensOut!: number;

  @Column({ type: 'double precision', default: 0 })
  usd!: number;

  @Column({ name: 'cpu_avg', type: 'double precision', default: 0 })
  cpuAvg!: number;

  @Column({ name: 'cpu_peak', type: 'double precision', default: 0 })
  cpuPeak!: number;

  @Column({ name: 'mem_avg', type: 'integer', default: 0 })
  memAvg!: number;

  @Column({ name: 'mem_peak', type: 'integer', default: 0 })
  memPeak!: number;

  @Column({ type: 'integer', default: 0 })
  resumed!: number;

  /** The time of the visit's calls other than helpers, kept for the code-review report time. */
  @Column({ name: 'report_ms', type: 'integer', default: 0 })
  reportMs!: number;

  /** 1 once the visit's figures are counted into its run. */
  @Column({ type: 'integer', default: 0 })
  kept!: number;

  /** What the run waited for between the end of the visit before and this visit's first event. Null for the first visit. */
  @Column({ name: 'prepared_ms', type: 'integer', nullable: true })
  preparedMs!: number | null;

  /** Bash tool calls of the visit that changed files through a script or `sed -i`. */
  @Column({ name: 'shell_edits', type: 'integer', default: 0 })
  shellEdits!: number;
}
