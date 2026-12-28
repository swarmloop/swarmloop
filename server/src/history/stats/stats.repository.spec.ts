import { DataSource } from 'typeorm';
import { DocumentEntity, RunEntity } from '../entities';
import { ServerStallEntity } from '../waits/server-stall.entities';
import { repositoryDatabase } from '../repository.spec-helpers';
import { StatsRepository } from './stats.repository';

function run(key: string, createdAt: string): Partial<RunEntity> {
  return {
    key,
    status: 'done',
    currentStep: 'done',
    runtime: 'claude',
    codeHost: '',
    createdAt,
    updatedAt: createdAt,
  };
}

describe('StatsRepository', () => {
  it('reads the latest requirements of each of the runs asked, and none of the others', async () => {
    const db = await repositoryDatabase();
    try {
      const data = db.app.get(DataSource);
      const [first, second, other] = await data
        .getRepository(RunEntity)
        .save(['a', 'b', 'c'].map((key) => run(key, '2026-11-05T00:00:00.000Z')));
      const document = (runId: number, kind: string, body: string): Partial<DocumentEntity> => ({
        runId,
        stepStatId: 0,
        kind,
        attempt: 1,
        body,
        path: 'p',
        createdAt: '2026-11-05T00:00:00.000Z',
      });
      await data
        .getRepository(DocumentEntity)
        .save([
          document(first.id, 'requirements', 'first draft'),
          document(first.id, 'requirements', 'final'),
          document(first.id, 'research', 'not requirements'),
          document(second.id, 'requirements', 'second'),
          document(other.id, 'requirements', 'not asked'),
        ]);

      const found = await db.app.get(StatsRepository).requirementsOf([first.id, second.id]);

      expect([...found]).toEqual([
        [first.id, 'final'],
        [second.id, 'second'],
      ]);
      expect(await db.app.get(StatsRepository).requirementsOf([])).toEqual(new Map());
    } finally {
      await db.close();
    }
  });

  it('reads the server stalls from the start of the range, and all when there is none, also without runs', async () => {
    const db = await repositoryDatabase();
    try {
      const stall = (startedAt: string): Partial<ServerStallEntity> => ({
        startedAt,
        durationMs: 20_000,
        kind: 'host-paused',
        runningAgents: 0,
        runningChecks: 0,
        runningSetups: 0,
        cpuPercent: 0,
        memoryBytes: 0,
      });
      await db.app
        .get(DataSource)
        .getRepository(ServerStallEntity)
        .save([stall('2026-10-01T00:00:00.000Z'), stall('2026-11-05T00:00:00.000Z')]);
      const stats = db.app.get(StatsRepository);

      expect(await stats.stallsSince('2026-11-01T00:00:00.000Z')).toEqual([
        { startedAt: '2026-11-05T00:00:00.000Z', durationMs: 20_000, kind: 'host-paused' },
      ]);
      expect(await stats.stallsSince(null)).toHaveLength(2);
    } finally {
      await db.close();
    }
  });
});
