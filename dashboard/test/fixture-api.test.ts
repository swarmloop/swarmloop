import { describe, expect, it } from 'vitest';
import type { OverviewView } from '@contract/api';
import type { DoneLatelyItem } from '@contract/views/overview/done';
import type { RunsPage } from '@contract/views/run-list';
import type { ReadinessView } from '@contract/views/readiness';
import { answer } from './fixture-api';

describe('the fixture API', () => {
  it('answers the active runs: the working run and the one that waits for a person', async () => {
    const { status, body } = await answer('/runs?part=active');
    expect(status).toBe(200);
    const page = body as RunsPage;
    expect(page.runs.map((run) => run.state)).toEqual(['working', 'waiting']);
    expect(page.next).toBeNull();
  });

  it('answers the stats whatever the days and the time zone', async () => {
    const { status, body } = await answer('/stats?days=7&tz=Europe%2FBerlin');
    expect(status).toBe(200);
    expect(body).toMatchObject({ totals: { runs: 4 } });
  });

  it('answers the Overview with the overview fixture whatever the range', async () => {
    const { status, body } = await answer('/overview?range=week&tz=-60');
    expect(status).toBe(200);
    const view = body as OverviewView;
    expect(view.period.buckets).toHaveLength(7);
    expect(view.returns.some((source) => source.retired)).toBe(true);
    expect(Object.keys(view.money)).toEqual(['reviewers', 'code', 'planning', 'backlogPlanner']);
  });

  it('answers no backlogs, the finished run, a ready server and a signed-in user', async () => {
    expect(await answer('/backlogs')).toEqual({ status: 200, body: [] });
    const done = (await answer('/overview/done')).body as DoneLatelyItem[];
    expect(done.map((item) => item.key)).toEqual(['run-merged']);
    const readiness = (await answer('/readiness')).body as ReadinessView;
    expect(readiness.items.every((item) => item.status === 'ok')).toBe(true);
    expect((await answer('/auth/me')).body).toMatchObject({ user: 'fixture' });
  });

  it('answers 404 to any other path, so that a call the fixtures miss shows', async () => {
    const { status, body } = await answer('/projects');
    expect(status).toBe(404);
    expect(body).toEqual({ message: 'No fixture answer for /projects' });
  });
});
