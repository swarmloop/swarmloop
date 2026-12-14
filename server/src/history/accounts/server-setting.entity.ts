import { Column, Entity, PrimaryColumn } from 'typeorm';

/** A setting of the server as a whole, as JSON text. */
@Entity('server_settings')
export class ServerSettingEntity {
  @PrimaryColumn()
  key!: string;

  @Column({ type: 'text' })
  value!: string;
}
