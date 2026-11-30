import type { ScreensConfig } from '../../../environment/image/manifest-types';
import { touchedPages } from './touched-pages';

const size = [{ width: 1, height: 1 }];
const screens: ScreensConfig = {
  serve: 'x',
  url: 'http://localhost:1',
  pages: [
    { name: 'home', path: '/', sizes: size, paths: ['web/home.tsx', 'web/shared/'] },
    { name: 'about', path: '/about', sizes: size, paths: ['web/about'] },
  ],
};

describe('touchedPages', () => {
  const names = (files: string[]) => touchedPages(screens, files).map((page) => page.name);

  it('matches a file that is a page path exactly', () => {
    expect(names(['web/home.tsx'])).toEqual(['home']);
  });

  it('matches a file under a folder path, with or without a trailing slash', () => {
    expect(names(['web/shared/a/b.ts'])).toEqual(['home']);
    expect(names(['web/about/x.ts'])).toEqual(['about']);
  });

  it('does not match a file that only shares a name prefix', () => {
    expect(names(['web/about-us.ts', 'web/home.tsx.bak'])).toEqual([]);
  });

  it('gives each touched page once', () => {
    expect(names(['web/home.tsx', 'web/shared/a.ts', 'web/about/y.ts'])).toEqual(['home', 'about']);
  });

  it('gives none without screens', () => {
    expect(touchedPages(undefined, ['web/home.tsx'])).toEqual([]);
  });
});
