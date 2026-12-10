import { Column, Entity, PrimaryColumn } from 'typeorm';

/** The prompt and answer of one call, kept apart from its row so that no sum over calls reads them. The id is the call's id; a call with neither text has no row. */
@Entity('agent_exchange_texts')
export class AgentExchangeTextEntity {
  @PrimaryColumn({ type: 'integer' })
  id!: number;

  @Column({ name: 'request_text', type: 'text' })
  requestText!: string;

  @Column({ name: 'response_text', type: 'text' })
  responseText!: string;
}
