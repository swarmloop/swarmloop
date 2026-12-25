import { Column, Entity, PrimaryColumn } from 'typeorm';

/** What the server knows of one runtime's prices and model list, with the time of the last refresh and of the last try. */
@Entity('runtime_models')
export class RuntimeModelEntity {
  @PrimaryColumn()
  runtime!: string;

  /** JSON object of model to price row. */
  @Column({ type: 'text', default: '{}' })
  prices!: string;

  /** JSON object of model to context tokens. */
  @Column({ type: 'text', default: '{}' })
  contexts!: string;

  @Column({ name: 'model_list', type: 'text', default: '' })
  modelList!: string;

  @Column({ name: 'refreshed_at', type: 'varchar', nullable: true })
  refreshedAt!: string | null;

  @Column({ name: 'tried_at', type: 'varchar', nullable: true })
  triedAt!: string | null;

  @Column({ type: 'text', nullable: true })
  failure!: string | null;
}

/** The repositories and owners one login sees on one host; login '' is the server's own token. */
@Entity('remote_lists')
export class RemoteListEntity {
  @PrimaryColumn()
  host!: string;

  @PrimaryColumn()
  login!: string;

  /** JSON array of repositories. */
  @Column({ type: 'text', default: '[]' })
  repositories!: string;

  /** JSON array of owners. */
  @Column({ type: 'text', default: '[]' })
  owners!: string;

  @Column({ name: 'refreshed_at', type: 'varchar', nullable: true })
  refreshedAt!: string | null;

  @Column({ name: 'tried_at', type: 'varchar', nullable: true })
  triedAt!: string | null;

  @Column({ type: 'text', nullable: true })
  failure!: string | null;
}
