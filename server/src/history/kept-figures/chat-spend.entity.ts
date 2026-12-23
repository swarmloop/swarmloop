import { Column, Entity, PrimaryColumn } from 'typeorm';

/** What a chat has spent so far, added to by the call writer, so opening a call never sums the chat's call rows. */
@Entity('chat_spend')
export class ChatSpendEntity {
  @PrimaryColumn({ name: 'chat_id', type: 'text' })
  chatId!: string;

  /** The own spend of every call row of the chat. */
  @Column({ type: 'double precision', default: 0 })
  usd!: number;
}
