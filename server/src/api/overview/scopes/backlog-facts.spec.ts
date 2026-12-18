import 'reflect-metadata';
import { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { DataSource } from 'typeorm';
import { FakeClock } from '../../../core/fake-clock.spec-helpers';
import { BacklogRepository } from '../../../history/backlog/backlog.repository';
import { seededBoot } from '../../runs-boot.spec-helpers';
import { meterDatabase } from '../../database-meter.spec-helpers';
import { NOW, backlogFactsOn, seedMilestone } from '../overview.spec-helpers';

type App = Awaited<ReturnType<typeof seededBoot>>;

async function withApp(body: (app: App) => Promise<void>): Promise<void> {
  const app = await seededBoot(await mkdtemp(join(tmpdir(), 'swarmloop-backlog-facts-')));
  try {
    await body(app);
  } finally {
    await app.close();
  }
}

describe('BacklogFacts', () => {
  it('keeps its read: the second current reads no statement', () =>
    withApp(async (app) => {
      await seedMilestone(app);
      const meter = meterDatabase(app.get(DataSource));
      const facts = backlogFactsOn(app, new FakeClock(NOW));

      const first = await meter.measure(() => facts.current());
      const second = await meter.measure(() => facts.current());

      expect(first.statements).toBeGreaterThan(0);
      expect(second.statements).toBe(0);
      expect(second.result).toBe(first.result);
    }));

  it('reads again on reread, and current then gives the new read', () =>
    withApp(async (app) => {
      const facts = backlogFactsOn(app, new FakeClock(NOW));
      expect((await facts.current()).backlogs).toHaveLength(0);
      await seedMilestone(app);
      expect((await facts.current()).backlogs).toHaveLength(0);

      const reread = await facts.reread();

      expect(reread.backlogs).toHaveLength(1);
      expect(await facts.current()).toBe(reread);
    }));

  it('reads again after a first read that failed', () =>
    withApp(async (app) => {
      const backlogs = app.get(BacklogRepository);
      const facts = backlogFactsOn(app, new FakeClock(NOW));
      const list = backlogs.listBacklogs.bind(backlogs);
      backlogs.listBacklogs = () => Promise.reject(new Error('database busy'));
      await expect(facts.current()).rejects.toThrow('database busy');

      backlogs.listBacklogs = list;

      await expect(facts.current()).resolves.toMatchObject({ backlogs: [] });
    }));

  it('keeps the earlier read when a reread fails', () =>
    withApp(async (app) => {
      const backlogs = app.get(BacklogRepository);
      const facts = backlogFactsOn(app, new FakeClock(NOW));
      const earlier = await facts.current();
      backlogs.listBacklogs = () => Promise.reject(new Error('database busy'));

      await expect(facts.reread()).rejects.toThrow('database busy');

      expect(await facts.current()).toBe(earlier);
    }));
});
