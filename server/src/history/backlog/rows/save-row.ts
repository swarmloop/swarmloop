import type { EntityManager } from 'typeorm';

export async function saveRow<Row extends { id: number }, Left extends keyof Row = never>(
  manager: EntityManager,
  target: new () => Row,
  row: Omit<Row, Left>,
): Promise<Omit<Row, Left>> {
  const { id, ...fields } = row as unknown as { id: number };
  if (id) {
    await manager.update(target, id, fields);
    return row;
  }
  const inserted = await manager.insert(target, fields);
  return { ...row, id: Number(inserted.identifiers[0]?.id) };
}
