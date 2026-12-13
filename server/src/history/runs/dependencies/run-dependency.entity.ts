import { Column, Entity, Index, PrimaryColumn } from 'typeorm';

/** A run that waits for another run to be merged: a backlog task's dependency, or a subtask's. One row per pair. */
@Entity('run_dependencies')
@Index('IDX_run_dependencies_depends_on', ['dependsOnRunId'])
export class RunDependencyEntity {
  @PrimaryColumn({ name: 'run_id', type: 'integer' })
  runId!: number;

  @PrimaryColumn({ name: 'depends_on_run_id', type: 'integer' })
  dependsOnRunId!: number;

  /** The file chain made this edge; a person or a planner did not. */
  @Column({ type: 'boolean', default: false })
  chained!: boolean;
}
