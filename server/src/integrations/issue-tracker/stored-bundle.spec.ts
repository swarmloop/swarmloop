import type { IssueBundle } from './issue-bundle';
import { currentBundle, type StoredBundle } from './stored-bundle';

const page = (source: 'confluence' | 'drive', id: string) => ({
  source,
  id,
  title: id,
  path: '',
  url: '',
  body: '',
  encoding: 'utf8',
});
const bundle = (extra: object): StoredBundle =>
  ({
    key: 'PROJ-1',
    summary: '',
    descriptionMarkdown: '',
    acceptanceCriteria: '',
    epic: null,
    comments: [],
    attachments: [],
    links: [],
    pages: [page('drive', 'd1')],
    ...extra,
  }) as unknown as StoredBundle;

describe('the current shape of a stored bundle', () => {
  it('puts the Confluence pages of an older stored bundle ahead of its other pages', () => {
    const read = currentBundle(bundle({ confluence: [page('confluence', 'c1')] }));

    expect(read.pages.map((item) => `${item.source}:${item.id}`)).toEqual(['confluence:c1', 'drive:d1']);
    expect(read).not.toHaveProperty('confluence');
  });

  it('keeps a current bundle, and one with an empty list of Confluence pages, as it is', () => {
    const current = bundle({}) as IssueBundle;

    expect(currentBundle(current)).toEqual(current);
    expect(currentBundle(bundle({ confluence: [] }))).toEqual(current);
  });
});
