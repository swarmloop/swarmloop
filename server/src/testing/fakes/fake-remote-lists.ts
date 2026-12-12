import type { RemoteListEntity } from '../../history/catalogs/tables';

/** The stored remote lists in memory, with the same reads and writes as RemoteListsRepository. A held save waits for its release. */
export class FakeRemoteLists {
  private readonly rows = new Map<string, RemoteListEntity>();
  private held: Promise<void> | null = null;
  private reached: () => void = () => undefined;

  /** Holds every saveList until the release; `reached` settles when a save is waiting. */
  holdSaves(): { release: () => void; reached: Promise<void> } {
    let release: () => void = () => undefined;
    this.held = new Promise<void>((resolve) => (release = resolve));
    const reached = new Promise<void>((resolve) => (this.reached = resolve));
    return { release, reached };
  }

  find(login: string, host: string): Promise<RemoteListEntity | null> {
    return Promise.resolve(this.rows.get(`${login}\u0000${host}`) ?? null);
  }

  async saveList(
    login: string,
    host: string,
    list: { repositories: string; owners: string },
    at: string,
  ): Promise<void> {
    this.reached();
    await this.held;
    this.put({ ...this.rowOf(login, host), ...list, refreshedAt: at, triedAt: at, failure: null });
  }

  saveFailure(login: string, host: string, failure: string, at: string): Promise<void> {
    this.put({ ...this.rowOf(login, host), triedAt: at, failure });
    return Promise.resolve();
  }

  async addRepository(login: string, host: string, repository: object): Promise<void> {
    const row = this.rowOf(login, host);
    await Promise.resolve();
    this.put({ ...row, repositories: JSON.stringify([...(JSON.parse(row.repositories) as unknown[]), repository]) });
  }

  private put(row: RemoteListEntity): void {
    this.rows.set(`${row.login}\u0000${row.host}`, row);
  }

  private rowOf(login: string, host: string): RemoteListEntity {
    return (
      this.rows.get(`${login}\u0000${host}`) ?? {
        host,
        login,
        repositories: '[]',
        owners: '[]',
        refreshedAt: null,
        triedAt: null,
        failure: null,
      }
    );
  }
}
