import { SystemClock } from '../../core/clock';
import { startFakeAtlassian } from '../../testing/fakes/fake-atlassian';
import type { FakeAtlassian } from '../../testing/fakes/fake-atlassian';
import type { IssueBundle, IssuePage } from '../issue-tracker/issue-bundle';
import { LinkedPagesService } from './linked-pages';

const ANN = { email: 'ann@example.com', token: 'ann-token', name: 'Ann' };
const AUTH = `Basic ${Buffer.from(`${ANN.email}:${ANN.token}`).toString('base64')}`;

const drivePage: IssuePage = {
  source: 'drive',
  id: 'doc-1',
  title: 'Spec',
  path: '',
  url: 'https://docs.example/doc-1',
  body: '',
  encoding: 'utf8',
};

describe('linked pages', () => {
  let site: FakeAtlassian;

  beforeEach(async () => {
    site = await startFakeAtlassian([ANN], { pages: { '11': 'Design', '12': 'Rollout' } });
  });
  afterEach(() => site.close());

  it('puts the Confluence pages into pages, ahead of the pages of other sources, in the order they were read', async () => {
    const service = new LinkedPagesService({} as never);
    const bundle = { pages: [drivePage] } as IssueBundle;
    const context = { runKey: 'PROJ-1', clock: new SystemClock(), headers: { Authorization: AUTH }, base: site.base };

    await service.take(bundle, `${site.base}/wiki/spaces/ENG/pages/11/Design`, context);
    await service.take(bundle, `${site.base}/wiki/spaces/ENG/pages/12/Rollout`, context);

    expect(bundle.pages.map((page) => [page.source, page.title])).toEqual([
      ['confluence', 'Design'],
      ['confluence', 'Rollout'],
      ['drive', 'Spec'],
    ]);
  });
});
