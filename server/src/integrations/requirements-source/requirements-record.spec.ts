import type { IssueBundle, IssuePage } from '../issue-tracker/issue-bundle';
import { buildRecord } from './requirements-record';

const page = (source: IssuePage['source'], id: string): IssuePage => ({
  source,
  id,
  title: `${source} ${id}`,
  path: '',
  url: `https://pages.example/${id}`,
  body: '',
  encoding: 'utf8',
});

const bundle = (key: string, pages: IssuePage[]): IssueBundle => ({
  key,
  summary: key,
  descriptionMarkdown: '',
  acceptanceCriteria: '',
  epic: null,
  comments: [],
  attachments: [],
  links: [],
  pages,
});

describe('the requirements record pages', () => {
  it('lists the pages of each bundle in order, once per source and id', () => {
    const bundles = [
      bundle('PROJ-1', [page('confluence', '1'), page('confluence', '2'), page('drive', '9')]),
      bundle('PROJ-2', [page('confluence', '2'), page('drive', '1')]),
    ];
    const record = buildRecord({ issueKeys: ['PROJ-1', 'PROJ-2'], bundle: bundles[0], bundles });

    expect(record.pages.map((item) => `${item.source}:${item.id}`)).toEqual([
      'confluence:1',
      'confluence:2',
      'drive:9',
      'drive:1',
    ]);
  });
});
