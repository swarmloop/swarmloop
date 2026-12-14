import { Column, Entity, PrimaryColumn } from 'typeorm';

/** The full output of one tool call, kept apart from its event so that no page of events reads it. The id is the event's id. */
@Entity('step_event_outputs')
export class StepEventOutputEntity {
  @PrimaryColumn({ name: 'event_id', type: 'integer' })
  eventId!: number;

  @Column({ type: 'text' })
  text!: string;
}
