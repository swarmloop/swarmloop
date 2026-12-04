import type { ScreensConfig } from '../../../environment/image/manifest-types';
import { checkedPages } from './checked-pages';

const size = [{ width: 1, height: 1 }];
const screens: ScreensConfig = {
  serve: 'x',
  url: 'http://localhost:1',
  pages: [
    { name: 'home', path: '/', sizes: size, paths: [] },
    { name: 'about', path: '/about', sizes: size, paths: [] },
    { name: 'run', path: '/runs/a', sizes: size, paths: [] },
  ],
};

describe('checkedPages', () => {
  const names = (asked: string[]) => checkedPages(screens, asked).map((page) => page.name);

  it('keeps the config order, whatever the order of the names', () => {
    expect(names(['run', 'home'])).toEqual(['home', 'run']);
  });

  it('drops a name the config has no page for', () => {
    expect(names(['about', 'missing'])).toEqual(['about']);
  });

  it('is none for no names or no screens', () => {
    expect(names([])).toEqual([]);
    expect(checkedPages(undefined, ['home'])).toEqual([]);
  });
});
