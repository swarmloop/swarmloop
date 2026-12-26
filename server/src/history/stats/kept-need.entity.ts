import { Column, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

/**
 * What one kind of work needed in its last visits, one row for each repository, kind (agent, setup, check or service) and
 * name (the step, the check or the service). A visit end writes its peak into the row, and a start reads the kept value.
 */
@Entity('kept_needs')
@Index('IDX_kept_needs_key', ['repository', 'kind', 'name'], { unique: true })
export class KeptNeedEntity {
  @PrimaryGeneratedColumn()
  id!: number;

  @Column({ type: 'varchar' })
  repository!: string;

  @Column({ type: 'varchar' })
  kind!: string;

  @Column({ type: 'varchar' })
  name!: string;

  /** The peak memory in bytes of the last visits, the newest last. */
  @Column({ type: 'jsonb', default: () => `'[]'` })
  peaks!: number[];

  /** The average CPU percentage of the last visits, the newest last. */
  @Column({ type: 'jsonb', default: () => `'[]'` })
  cpus!: number[];

  /** The ISO time of the last write. */
  @Column({ name: 'updated_at', type: 'varchar' })
  updatedAt!: string;
}
