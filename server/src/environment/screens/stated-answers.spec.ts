import type { ScreenPage } from '../image/manifest-types';
import { statedAnswers, type NamedAnswer } from './stated-answers';

const BASE_LINE = { method: 'GET', path: '/api/base', status: 403 } as const;
const TREE_LINE = { method: 'GET', path: '/api/tree', status: 'empty' } as const;
const BRIEF_LINE = { method: 'GET', path: '/api/brief', status: 404 } as const;

function page(name: string, answers?: ScreenPage['answers']): ScreenPage {
  return { name, path: `/${name}`, sizes: [{ width: 1440, height: 900 }], ...(answers ? { answers } : {}) };
}

describe('statedAnswers', () => {
  it('counts a line the base page of the same name states, and a line the brief names for the page', () => {
    const tree = page('home', [BASE_LINE, BRIEF_LINE]);
    const base = [page('home', [BASE_LINE])];
    const named: NamedAnswer[] = [{ page: 'home', ...BRIEF_LINE }];
    expect(statedAnswers(tree, base, named)).toEqual({ counted: [BASE_LINE, BRIEF_LINE], uncounted: [] });
  });

  it('leaves out a line only the tree states', () => {
    expect(statedAnswers(page('home', [TREE_LINE]), [page('home')], [])).toEqual({
      counted: [],
      uncounted: [TREE_LINE],
    });
  });

  it('leaves out a line whose status differs from the one the base states', () => {
    const differs = { ...BASE_LINE, status: 404 } as const;
    expect(statedAnswers(page('home', [differs]), [page('home', [BASE_LINE])], [])).toEqual({
      counted: [],
      uncounted: [differs],
    });
  });

  it('does not count a named entry that names another page', () => {
    const named: NamedAnswer[] = [{ page: 'settings', ...TREE_LINE }];
    expect(statedAnswers(page('home', [TREE_LINE]), [page('home')], named)).toEqual({
      counted: [],
      uncounted: [TREE_LINE],
    });
  });

  it('puts a named line the page does not state in neither list', () => {
    const named: NamedAnswer[] = [{ page: 'home', ...BRIEF_LINE }];
    expect(statedAnswers(page('home', [TREE_LINE]), undefined, named)).toEqual({
      counted: [],
      uncounted: [TREE_LINE],
    });
  });

  it('counts nothing from the base when there are no base pages', () => {
    expect(statedAnswers(page('home', [BASE_LINE]), undefined, [])).toEqual({ counted: [], uncounted: [BASE_LINE] });
  });
});
