import { EventSubscriber } from 'typeorm';
import type { EntitySubscriberInterface, InsertEvent, UpdateEvent } from 'typeorm';
import { postgresText } from './postgres-text';

/** Every string field of an entity with U+0000 replaced, because PostgreSQL text cannot hold it. */
function cleanStrings(entity: object | undefined): void {
  if (!entity) return;
  const fields = entity as Record<string, unknown>;
  for (const [name, value] of Object.entries(fields)) {
    if (typeof value === 'string') fields[name] = postgresText(value);
  }
}

/** Keeps an entity save working on text that holds U+0000: it is stored as U+FFFD, as the raw statements and the move do. */
@EventSubscriber()
export class TextSubscriber implements EntitySubscriberInterface {
  beforeInsert(event: InsertEvent<object>): void {
    cleanStrings(event.entity);
  }

  beforeUpdate(event: UpdateEvent<object>): void {
    cleanStrings(event.entity ?? undefined);
  }
}
