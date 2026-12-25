import { Column, Entity, PrimaryColumn } from 'typeorm';

/** A run that finished and that the checks report pass has not looked at yet. */
@Entity('checks_pending_runs')
export class ChecksPendingRunEntity {
  @PrimaryColumn({ name: 'run_id', type: 'integer' })
  runId!: number;

  /** When the run's finish was written. */
  @Column({ name: 'created_at', type: 'text' })
  createdAt!: string;
}
