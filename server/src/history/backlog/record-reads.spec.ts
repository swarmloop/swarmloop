import { DataSource } from 'typeorm';
import type { BacklogEventKind } from '../../contract/backlog/backlog';
import { measureStatements } from '../../testing/query-count.spec-helpers';
import { queryPlan } from '../database/query-plan.spec-helpers';
import { seedBacklog, withBacklogs } from './backlog.repository.spec-helpers';
import { latestMainEvents } from './record-reads';

describe('latestMainEvents', () => {
  it('gives the newest main event of each repository of each backlog, nothing for a backlog with none and nothing from other kinds', () =>
    withBacklogs(async (backlogs, db) => {
      const shop = (await seedBacklog(backlogs, 'shop')).id as number;
      const blog = (await seedBacklog(backlogs, 'blog')).id as number;
      await seedBacklog(backlogs, 'quiet');
      const record = (backlogId: number, kind: BacklogEventKind, repository: string, head: string) =>
        backlogs.recordEvent(backlogId, `${kind}:${repository}:${head}`, kind, { repository, head });

      await record(shop, 'main-red', 'web', 'a1');
      await record(shop, 'task-merged', 'web', 'a2');
      await record(shop, 'main-green', 'web', 'a3');
      await record(shop, 'main-red', 'server', 'b1');
      await record(blog, 'main-green', 'web', 'c1');
      await record(blog, 'action', 'web', 'c2');
      await record(blog, 'main-red', 'web', 'c3');
      await record(blog, 'task-merged', 'api', 'd1');

      expect(await latestMainEvents(db.app.get(DataSource).manager)).toEqual([
        { backlogId: shop, repository: 'web', kind: 'main-green' },
        { backlogId: shop, repository: 'server', kind: 'main-red' },
        { backlogId: blog, repository: 'web', kind: 'main-red' },
      ]);
    }));

  it('reads the events of the main kinds by their own index, with no scan of backlog_events', () =>
    withBacklogs(async (backlogs, db) => {
      const shop = (await seedBacklog(backlogs, 'shop')).id as number;
      await backlogs.recordEvent(shop, 'main-red:web:a1', 'main-red', { repository: 'web' });
      await backlogs.recordEvent(shop, 'task-merged:a', 'task-merged', { slug: 'a' });
      const dataSource = db.app.get(DataSource);

      const { counted } = await measureStatements(dataSource, () => latestMainEvents(dataSource.manager));
      expect(counted).toHaveLength(1);
      const plan = await queryPlan(dataSource, counted[0].text, counted[0].values);

      expect(plan.indexes).toEqual(['IDX_backlog_events_main']);
      expect(plan.sequentialScans).toEqual([]);
    }));
});
