import { getRepositoryToken } from '@nestjs/typeorm';
import type { Repository } from 'typeorm';
import { ConnectionEntity } from '../../history/accounts/connection-entities';
import type { TestApp } from '../../testing/test-app';

/**
 * Holds the next read of a connection row: the real read is done at once, and its row is handed over only when
 * `release` is called. `read` settles when the real read has finished.
 */
export function holdNextConnectionRead(app: TestApp): { read: Promise<void>; release: () => void } {
  const rows = app.app.get<Repository<ConnectionEntity>>(getRepositoryToken(ConnectionEntity));
  const original = rows.findOneBy.bind(rows);
  let release = (): void => undefined;
  let readDone = (): void => undefined;
  const read = new Promise<void>((resolve) => (readDone = resolve));
  const released = new Promise<void>((resolve) => (release = resolve));
  const spy = jest.spyOn(rows, 'findOneBy').mockImplementationOnce(async (where) => {
    const row = await original(where);
    readDone();
    await released;
    return row;
  });
  return {
    read,
    release: () => {
      release();
      spy.mockRestore();
    },
  };
}
