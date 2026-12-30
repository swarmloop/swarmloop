import { mkdirSync, mkdtempSync, writeFileSync } from 'fs';
import { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import type { SandboxMount } from '../../core/files/sandbox-mount';
import { AppConfig } from '../../config/env/env';
import { testEnv } from '../../config/env/env.spec-helpers';
import { RequiredCheckFailed } from '../../environment/project/environments';
import type { DocumentRepository } from '../../history/documents/document.repository';
import { attachmentsDir, checkFilesDir, imagesDir } from '../../history/files/run-paths';
import { ARTIFACTS } from '../contract/artifacts';
import { git, repoTemplate } from '../../testing/git-fixture';
import { heldLooks } from '../shared/screens/approved-looks';
import { checkLooks } from './looks-check';
import type { ReadScreens } from './screens-check';

const KEY = 'PROJ-1';
const RUN = { key: KEY, parentRunId: null, files: '[]' };
const ROUNDS = { checkFiles: 1, screens: 1 };
/** The screens of the clone below, as the checks step's capture read them. */
const READ: ReadScreens[] = [
  {
    repo: 'billing-api',
    version: 'the tree as it is (abc1234)',
    pages: [
      {
        name: 'overview',
        path: '/',
        sizes: [
          { width: 20, height: 10 },
          { width: 40, height: 20 },
        ],
      },
    ],
  },
];
const STATE = 'looks/overview/menu-open-20x10-light.png';
const PAGE = 'overview-20x10-light.png';

const MANIFEST = JSON.stringify({
  version: 1,
  image: 'node:22',
  design: { rules: 'DESIGN.md' },
  screens: {
    serve: 'npm start',
    url: 'http://localhost:3000',
    pages: [
      {
        name: 'overview',
        path: '/',
        sizes: [
          { width: 20, height: 10 },
          { width: 40, height: 20 },
        ],
      },
    ],
  },
});

const copy = repoTemplate(({ clone }) => {
  git(clone, ['config', 'user.email', 'dev@example.com']);
  git(clone, ['config', 'user.name', 'Dev']);
  writeFileSync(join(clone, '.swarmloop.json'), MANIFEST);
  git(clone, ['add', '.']);
  git(clone, ['commit', '-m', 'init']);
});

interface Look {
  page: string;
  picture: string;
  state?: string;
  width?: number;
  height?: number;
}

let committed: Promise<string> | null = null;

/** The one repository every test reads: no test writes into it, so they share one clone of it. */
function committedClone(): Promise<string> {
  committed ??= mkdtemp(join(tmpdir(), 'swarmloop-looks-check-')).then((root) => copy(root, 'billing-api').clone);
  return committed;
}

/** A run whose plan approves `looks`, with a repository whose screens name the page `overview`. */
async function setup(looks: Look[]) {
  const clone = await committedClone();
  const config = new AppConfig(testEnv({ SWARMLOOP_ROOT: mkdtempSync(join(tmpdir(), 'swarmloop-looks-')) }));
  put(join(attachmentsDir(config, KEY), 'look.png'));
  put(join(attachmentsDir(config, KEY), 'menu.png'));
  const documents = {
    latestBody: async (key: string, kind: string) =>
      key === KEY && kind === ARTIFACTS.planResult.kind
        ? ARTIFACTS.planResult.format({
            summary: [],
            plan: ['Do it'],
            questions: [],
            contract: [],
            tasks: [],
            keep: [],
            approvedLooks: looks,
          })
        : null,
  } as unknown as DocumentRepository;
  const mounts: SandboxMount[] = [{ hostPath: clone, containerPath: '/work/billing-api' }];
  return { config, mounts, deps: { config, runs: { findById: async () => null }, documents } };
}

function put(path: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, 'png');
}

async function failureOf(promise: Promise<void>): Promise<RequiredCheckFailed> {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(RequiredCheckFailed);
  return error as RequiredCheckFailed;
}

const PERSON = { page: 'overview', picture: '/work/brief/attachments/look.png' };
const DRAWN = {
  page: 'overview',
  picture: '/work/brief/attachments/menu.png',
  state: 'menu-open',
  width: 20,
  height: 10,
};

/** Holds the run's looks as the checks step does, then checks them against the screens read and rounds. */
async function check(
  deps: Parameters<typeof heldLooks>[0],
  mounts: SandboxMount[],
  read: ReadScreens[] = READ,
  rounds = ROUNDS,
  run = RUN,
  repos = ['billing-api'],
): Promise<void> {
  return checkLooks(deps, run, mounts, read, rounds, await heldLooks(deps, run, mounts, repos));
}

describe('checkLooks', () => {
  it('checks no look of a design task, whose files are the design rules file only', async () => {
    const { mounts, deps } = await setup([DRAWN]);
    await expect(check(deps, mounts, READ, ROUNDS, { ...RUN, files: '["DESIGN.md"]' })).resolves.toBeUndefined();
  });

  it('reads each design rules file with its repository in front, when the run has several', async () => {
    const { mounts, deps } = await setup([DRAWN]);
    mounts.push({ hostPath: mkdtempSync(join(tmpdir(), 'swarmloop-looks-api-')), containerPath: '/work/api' });
    const repos = ['billing-api', 'api'];
    await expect(
      check(deps, mounts, READ, ROUNDS, { ...RUN, files: '["billing-api/DESIGN.md"]' }, repos),
    ).resolves.toBeUndefined();
    await expect(check(deps, mounts, READ, ROUNDS, { ...RUN, files: '["api/DESIGN.md"]' }, repos)).rejects.toThrow(
      STATE,
    );
  });

  it('fails a state look whose screenshot the browser test did not save, naming the file and the artifacts folder', async () => {
    const { mounts, deps } = await setup([DRAWN]);
    const error = await failureOf(check(deps, mounts));
    expect(error.message).toContain(STATE);
    expect(error.message).toContain("browser test saves a state's screenshot in its check's artifacts folder");
    expect(error.failed).toEqual([{ repo: 'billing-api', command: 'looks', tail: expect.stringContaining(STATE) }]);
  });

  it('fails a state look found only in an older check-files attempt', async () => {
    const { config, mounts, deps } = await setup([DRAWN]);
    put(join(checkFilesDir(config, KEY), '1', 'billing-api', '1', STATE));
    await expect(check(deps, mounts, READ, { checkFiles: 2, screens: 1 })).rejects.toThrow(STATE);
  });

  it('passes a state look whose screenshot is in this attempt', async () => {
    const { config, mounts, deps } = await setup([DRAWN]);
    put(join(checkFilesDir(config, KEY), '1', 'billing-api', '1', STATE));
    await expect(check(deps, mounts)).resolves.toBeUndefined();
  });

  it('fails a page look with no page screenshot in this round', async () => {
    const { mounts, deps } = await setup([PERSON]);
    await expect(check(deps, mounts)).rejects.toThrow(PAGE);
  });

  it('fails a page look whose screenshot is left in an older round than the newest, which has none', async () => {
    const { config, mounts, deps } = await setup([PERSON]);
    put(join(imagesDir(config, KEY), 'checks', '1', PAGE));
    mkdirSync(join(imagesDir(config, KEY), 'checks', '2'), { recursive: true });
    await expect(check(deps, mounts, READ, { checkFiles: 1, screens: 2 })).rejects.toThrow(PAGE);
  });

  it('passes a page look whose screenshot is in this round', async () => {
    const { config, mounts, deps } = await setup([PERSON]);
    put(join(imagesDir(config, KEY), 'checks', '1', PAGE));
    await expect(check(deps, mounts)).resolves.toBeUndefined();
  });

  it('fails a look for a page the committed screens lack, naming the page', async () => {
    const { mounts, deps } = await setup([{ page: 'settings', picture: '/work/brief/attachments/look.png' }]);
    const error = await failureOf(check(deps, mounts));
    expect(error.message).toContain('settings');
    expect(error.message).toContain(
      "the screens of the run's .swarmloop.json, read from billing-api: the tree as it is (abc1234), lack this page",
    );
  });

  it("checks a person's look at the page's first size, and a drawn look at its own size", async () => {
    const second = {
      page: 'overview',
      picture: '/work/brief/attachments/menu.png',
      state: 'menu-open',
      width: 40,
      height: 20,
    };
    const { config, mounts, deps } = await setup([PERSON]);
    put(join(imagesDir(config, KEY), 'checks', '1', 'overview-40x20-light.png'));
    await expect(check(deps, mounts)).rejects.toThrow(PAGE);
    put(join(imagesDir(config, KEY), 'checks', '1', PAGE));
    await expect(check(deps, mounts)).resolves.toBeUndefined();

    const drawn = await setup([second]);
    put(join(checkFilesDir(drawn.config, KEY), '1', 'billing-api', '1', 'looks/overview/menu-open-40x20-light.png'));
    await expect(check(drawn.deps, drawn.mounts)).resolves.toBeUndefined();
  });

  it('checks a look against the committed screens it is given, without reading the repository again', async () => {
    const { config, mounts, deps } = await setup([PERSON]);
    put(join(imagesDir(config, KEY), 'checks', '1', PAGE));
    await expect(check(deps, mounts, [])).rejects.toThrow("the screens of the run's .swarmloop.json lack this page");
  });

  it('names every problem in one message, with one failed entry named looks', async () => {
    const { mounts, deps } = await setup([
      DRAWN,
      PERSON,
      { page: 'settings', picture: '/work/brief/attachments/look.png' },
    ]);
    const error = await failureOf(check(deps, mounts));
    expect(error.failed).toHaveLength(1);
    expect(error.failed[0]?.command).toBe('looks');
    expect(error.failed[0]?.tail.split('\n')).toHaveLength(3);
    expect(error.message).toContain(STATE);
    expect(error.message).toContain(PAGE);
    expect(error.message).toContain('settings');
  });

  it('checks nothing when the run has no approved look', async () => {
    const { mounts, deps } = await setup([]);
    await expect(check(deps, mounts)).resolves.toBeUndefined();
  });
});
