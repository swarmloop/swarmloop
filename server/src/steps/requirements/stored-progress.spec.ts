import { parseProgress } from './stored-progress';

const page = (source: string, id: string) => ({ source, id, title: id, path: '', url: '', body: '', encoding: 'utf8' });
const bundle = (extra: object) => ({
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
});

describe('the stored requirements progress', () => {
  it('puts the Confluence pages of an older stored bundle ahead of its other pages', () => {
    const body = JSON.stringify({ issues: { 'PROJ-1': bundle({ confluence: [page('confluence', 'c1')] }) } });

    const read = parseProgress(body).issues['PROJ-1'];

    expect(read?.pages.map((item) => `${item.source}:${item.id}`)).toEqual(['confluence:c1', 'drive:d1']);
    expect(read).not.toHaveProperty('confluence');
  });

  it('keeps a current bundle as it is and reads an empty or broken body as no progress', () => {
    const current = bundle({});

    expect(parseProgress(JSON.stringify({ issues: { 'PROJ-1': current } })).issues['PROJ-1']).toEqual(current);
    expect(parseProgress(null)).toEqual({ issues: {} });
    expect(parseProgress('{broken')).toEqual({ issues: {} });
  });
});
