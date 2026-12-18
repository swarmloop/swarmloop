import { Column, Entity, PrimaryColumn } from 'typeorm';

/** A step's launch count and its agent session. `ownerKey` is the run key for the count and the chat key for the session, and `step` is the step or its session home. */
@Entity('agent_steps')
export class AgentStepEntity {
  @PrimaryColumn({ name: 'owner_key' })
  ownerKey!: string;

  @PrimaryColumn()
  step!: string;

  @Column({ type: 'integer', default: 0 })
  launches!: number;

  @Column({ name: 'chat_id', type: 'varchar', nullable: true })
  chatId!: string | null;

  @Column({ type: 'varchar', nullable: true })
  runtime!: string | null;

  @Column({ type: 'varchar', nullable: true })
  model!: string | null;

  @Column({ type: 'boolean', nullable: true })
  resumed!: boolean | null;

  @Column({ type: 'boolean', nullable: true })
  completed!: boolean | null;

  @Column({ name: 'kill_reason', type: 'varchar', nullable: true })
  killReason!: string | null;

  @Column({ type: 'double precision', nullable: true })
  usd!: number | null;

  @Column({ name: 'result_name', type: 'varchar', nullable: true })
  resultName!: string | null;

  @Column({ name: 'updated_at' })
  updatedAt!: string;
}
