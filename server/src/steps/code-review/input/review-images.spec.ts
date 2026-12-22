import { mkdirSync, mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { AppConfig } from '../../../config/env/env';
import { testEnv } from '../../../config/env/env.spec-helpers';
import type { SandboxMount } from '../../../core/files/sandbox-mount';
import { attachmentsDir, checkFilesDir, imagesDir } from '../../../history/files/run-paths';
import { git } from '../../../testing/git-fixture';
import { reviewImages } from './review-images';

const root = mkdtempSync(join(tmpdir(), 'swarmloop-review-images-'));
const config = new AppConfig(testEnv({ SWARMLOOP_ROOT: root }));

function touch(folder: string, name: string): void {
  mkdirSync(join(folder, name, '..'), { recursive: true });
  writeFileSync(join(folder, name), 'x');
}

/** A repository whose committed manifest names screens, with its design rules in `rules`. */
function mountWith(name: string, design: object | null, withScreens = true): SandboxMount[] {
  const path = join(root, 'tree', name);
  mkdirSync(path, { recursive: true });
  git(path, ['init', '-q']);
  const screens = {
    serve: 'npm start',
    url: 'http://localhost:3000',
    pages: [{ name: 'overview', path: '/', sizes: [{ width: 20, height: 10 }] }],
  };
  const manifest = { version: 1, image: 'node:22', ...(withScreens ? { screens } : {}), design };
  writeFileSync(join(path, '.swarmloop.json'), JSON.stringify(manifest));
  git(path, ['add', '.']);
  git(path, ['-c', 'user.email=a@b.c', '-c', 'user.name=A', 'commit', '-q', '-m', 'm']);
  return [{ hostPath: path, containerPath: '/work', readonly: true }];
}

describe('reviewImages', () => {
  it('lists the latest checks round, the references and mockups, the image attachments and the rules path', async () => {
    const images = imagesDir(config, 'R-1');
    touch(images, 'checks/1/overview-20x10-light.png');
    touch(images, 'checks/2/overview-20x10-light.png');
    touch(images, 'checks/10/overview-20x10-light.png');
    touch(images, 'checks/10/overview-390x844-light.png');
    touch(images, 'plan/1/mockup-overview-20x10-light.png');
    touch(images, 'plan/1/reference-overview-20x10-light.png');
    touch(images, 'implement/1/overview-20x10-light.png');
    touch(attachmentsDir(config, 'R-1'), 'sketch.jpg');
    touch(attachmentsDir(config, 'R-1'), 'notes.txt');
    const section = await reviewImages(config, 'R-1', mountWith('rules', { rules: 'docs/RULES.md' }));
    expect(section?.heading).toBe('Screens');
    const lines = section?.body.split('\n') ?? [];
    expect(lines).toEqual(
      expect.arrayContaining([
        '- /work/brief/images/checks/10/overview-20x10-light.png',
        '- /work/brief/images/checks/10/overview-390x844-light.png',
        '- /work/brief/images/plan/1/mockup-overview-20x10-light.png',
        '- /work/brief/images/plan/1/reference-overview-20x10-light.png',
        '- /work/brief/attachments/sketch.jpg',
        'The design rules of the project are in docs/RULES.md.',
      ]),
    );
    expect(section?.body).not.toContain('checks/1/');
    expect(section?.body).not.toContain('checks/2/');
    expect(section?.body).not.toContain('implement/1/');
    expect(section?.body).not.toContain('notes.txt');
  });

  it('pairs each size of a page with its approved picture and the screenshot of that size in the latest round, or says there is none', async () => {
    const images = imagesDir(config, 'R-4');
    touch(images, 'checks/1/overview-20x10-light.png');
    touch(images, 'checks/2/overview-20x10-light.png');
    const picture = '/work/brief/epics/EPIC-1/attachments/overview.png';
    const looks = [
      {
        page: 'overview',
        pictures: [picture],
        renders: [
          { width: 20, height: 10, scheme: 'light' as const, path: picture },
          { width: 390, height: 844, scheme: 'light' as const, path: picture },
        ],
      },
    ];
    const section = await reviewImages(config, 'R-4', mountWith('looks', {}), looks);
    const lines = section?.body.split('\n') ?? [];
    expect(lines).toEqual(
      expect.arrayContaining([
        `- overview, 20x10, light: /work/brief/images/checks/2/overview-20x10-light.png against the approved picture ${picture}`,
        `- overview, 390x844, light: no screenshot in the latest checks round against the approved picture ${picture}`,
      ]),
    );
    expect(section?.body).toContain('every visible difference is a return');
    expect(section?.body).toContain('region by region, or that nothing does');
  });

  it('pairs a state picture with the state screenshot of the check files, and says when that file is missing', async () => {
    touch(imagesDir(config, 'R-9'), 'checks/1/overview-20x10-light.png');
    touch(checkFilesDir(config, 'R-9'), '1/web/1/looks/overview/menu-20x10-light.png');
    const picture = '/work/brief/attachments/menu.png';
    const looks = [
      {
        page: 'overview',
        pictures: [picture],
        renders: [
          { width: 20, height: 10, scheme: 'light' as const, state: 'menu', path: picture },
          { width: 20, height: 10, scheme: 'light' as const, state: 'drawer', path: picture },
        ],
      },
    ];
    const section = await reviewImages(config, 'R-9', mountWith('state', {}), looks);
    expect(section?.body.split('\n')).toEqual(
      expect.arrayContaining([
        `- overview, menu, 20x10, light: /work/brief/images/check-files/1/web/1/looks/overview/menu-20x10-light.png against the approved picture ${picture}`,
        `- overview, drawer, 20x10, light: no screenshot in the latest checks round against the approved picture ${picture}`,
      ]),
    );
  });

  it('pairs the screenshot of a page with an approved picture at its first size, and judges it strictly by its place in the epic', async () => {
    touch(imagesDir(config, 'R-6'), 'checks/1/overview-1440x900-light.png');
    const picture = '/work/brief/epics/EPIC-1/attachments/overview.png';
    const looks = [
      {
        page: 'overview',
        pictures: [picture],
        renders: [{ width: 1440, height: 900, scheme: 'light' as const, path: picture }],
      },
    ];

    const part = await reviewImages(config, 'R-6', mountWith('picture-part', {}), looks, true);
    const top = await reviewImages(config, 'R-6', mountWith('picture-top', {}), looks, false);

    for (const section of [part, top]) {
      expect(section?.body).toContain(
        `- overview, 1440x900, light: /work/brief/images/checks/1/overview-1440x900-light.png against the approved picture ${picture}`,
      );
      expect(section?.body).toContain('A page with approved pictures is judged strictly by each of them');
      expect(section?.body).toContain('listed region by region');
    }
    expect(part?.body).toContain('judge only the piece of the page your task builds, as your task names it');
    expect(part?.body).not.toContain('judge the whole page');
    expect(top?.body).toContain('judge the whole page');
    expect(top?.body).not.toContain('only the piece');
  });

  it('pairs a dark approved picture with the dark screenshot of its page, and not the light one', async () => {
    touch(imagesDir(config, 'R-8'), 'checks/1/overview-1440x900-light.png');
    touch(imagesDir(config, 'R-8'), 'checks/1/overview-1440x900-dark.png');
    const picture = '/work/brief/attachments/dark.png';
    const looks = [
      {
        page: 'overview',
        pictures: [picture],
        renders: [{ width: 1440, height: 900, scheme: 'dark' as const, path: picture }],
      },
    ];
    const section = await reviewImages(config, 'R-8', mountWith('dark-picture', {}), looks);
    const pairs = (section?.body.split('\n') ?? []).filter(
      (line) => line.startsWith('- ') && line.includes(' against '),
    );
    expect(pairs).toEqual([
      `- overview, 1440x900, dark: /work/brief/images/checks/1/overview-1440x900-dark.png against the approved picture ${picture}`,
    ]);
  });

  it('pairs the screenshot of a page with each of its approved pictures, the whole page and a piece, on its own line', async () => {
    touch(imagesDir(config, 'R-7'), 'checks/1/overview-1440x900-light.png');
    const whole = '/work/brief/attachments/backlog-approved.png';
    const panel = '/work/brief/attachments/backlogs-panel-approved.png';
    const looks = [
      {
        page: 'overview',
        pictures: [whole, panel],
        renders: [
          { width: 1440, height: 900, scheme: 'light' as const, path: whole },
          { width: 1440, height: 900, scheme: 'light' as const, path: panel },
        ],
      },
    ];

    const section = await reviewImages(config, 'R-7', mountWith('two-pictures', {}), looks, true);

    const screenshot = '/work/brief/images/checks/1/overview-1440x900-light.png';
    expect(section?.body.split('\n')).toEqual(
      expect.arrayContaining([
        `- overview, 1440x900, light: ${screenshot} against the approved picture ${whole}`,
        `- overview, 1440x900, light: ${screenshot} against the approved picture ${panel}`,
      ]),
    );
    expect(section?.body).toContain('judged strictly by each of them, the whole page and its pieces');
  });

  it('adds no look lines without a judged page, so the section is today’s', async () => {
    touch(imagesDir(config, 'R-5'), 'checks/1/overview-20x10-light.png');
    const section = await reviewImages(config, 'R-5', mountWith('plain', {}), []);
    expect(section?.body).not.toContain('mockup render');
    expect(section?.body).not.toContain('region by region');
  });

  it('takes the design rules of the first repository that names screens', async () => {
    touch(imagesDir(config, 'R-3'), 'checks/1/overview-20x10-light.png');
    const noScreens = mountWith('no-screens', {}, false);
    const both = [...noScreens, ...mountWith('second', { rules: 'docs/SECOND.md' })];
    const section = await reviewImages(config, 'R-3', both);
    expect(section?.body.split('\n')).toContain('The design rules of the project are in docs/SECOND.md.');
    expect(await reviewImages(config, 'R-3', noScreens)).toBeNull();
  });

  it('is null when the run has no checks folder or its round is empty', async () => {
    const mounts = mountWith('empty', {});
    touch(imagesDir(config, 'R-2'), 'plan/1/mockup-overview-20x10-light.png');
    expect(await reviewImages(config, 'R-2', mounts)).toBeNull();
    mkdirSync(join(imagesDir(config, 'R-2'), 'checks', '1'), { recursive: true });
    expect(await reviewImages(config, 'R-2', mounts)).toBeNull();
  });
});
