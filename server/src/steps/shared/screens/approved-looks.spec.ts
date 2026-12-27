import { mkdirSync, mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { AppConfig } from '../../../config/env/env';
import { testEnv } from '../../../config/env/env.spec-helpers';
import type { DocumentRepository } from '../../../history/documents/document.repository';
import type { RunEntity } from '../../../history/entities';
import { attachmentsDir } from '../../../history/files/run-paths';
import { ARTIFACTS } from '../../contract/artifacts';
import { approvedLooks, heldLooks, lookPicturePath, ownApprovedLooks, resolvePicture } from './approved-looks';

const EPIC = { id: 1, key: 'EPIC-1', parentRunId: null } as RunEntity;
const PART = { id: 2, key: 'EPIC-1-a', parentRunId: 1 } as RunEntity;

function setup(
  held: Record<string, string[]>,
  plans: Record<
    string,
    { page: string; picture: string; scheme?: 'light' | 'dark'; state?: string; width?: number; height?: number }[]
  >,
  briefs: Record<string, string[]> = {},
) {
  const config = new AppConfig(testEnv({ SWARMLOOP_ROOT: mkdtempSync(join(tmpdir(), 'swarmloop-looks-')) }));
  for (const [owner, names] of Object.entries(held)) {
    mkdirSync(attachmentsDir(config, owner), { recursive: true });
    for (const name of names) writeFileSync(join(attachmentsDir(config, owner), name), 'png');
  }
  const documents = {
    latestBody: async (key: string, kind: string) =>
      kind === ARTIFACTS.researchResult.kind && briefs[key]
        ? ARTIFACTS.researchResult.format({ summary: [], questions: [], impact: [], checkPages: briefs[key] })
        : kind === ARTIFACTS.planResult.kind && plans[key]
          ? ARTIFACTS.planResult.format({
              summary: [],
              plan: ['Do it'],
              questions: [],
              contract: [],
              tasks: [],
              keep: [],
              approvedLooks: plans[key],
            })
          : null,
  } as unknown as DocumentRepository;
  const runs = { findById: async (id: number) => [EPIC, PART].find((run) => run.id === id) ?? null };
  return { config, documents, runs };
}

describe('approvedLooks', () => {
  it("gives a run's own look, seen at its own attachments path", async () => {
    const deps = setup(
      { 'EPIC-1': ['look.png'] },
      { 'EPIC-1': [{ page: 'backlogs', picture: '/work/brief/attachments/look.png' }] },
    );
    const looks = await approvedLooks(EPIC, deps);
    expect(looks).toEqual([{ page: 'backlogs', scheme: 'light', owner: 'EPIC-1', name: 'look.png' }]);
    expect(lookPicturePath(EPIC, looks[0])).toBe('/work/brief/attachments/look.png');
  });

  it('gives the scheme a look names, and light for a look that names none', async () => {
    const deps = setup(
      { 'EPIC-1': ['look.png', 'panel.png'] },
      {
        'EPIC-1': [
          { page: 'backlogs', picture: '/work/brief/attachments/look.png', scheme: 'dark' },
          { page: 'backlogs', picture: '/work/brief/attachments/panel.png' },
        ],
      },
    );
    expect((await approvedLooks(EPIC, deps)).map((look) => [look.name, look.scheme])).toEqual([
      ['look.png', 'dark'],
      ['panel.png', 'light'],
    ]);
  });

  it("gives a run's own looks only, with no look of the epic above it", async () => {
    const deps = setup(
      { 'EPIC-1': ['look.png'], 'EPIC-1-a': ['own.png'] },
      {
        'EPIC-1': [{ page: 'backlogs', picture: '/work/brief/attachments/look.png' }],
        'EPIC-1-a': [{ page: 'settings', picture: '/work/brief/attachments/own.png' }],
      },
    );
    expect(await ownApprovedLooks(PART, deps)).toEqual([
      { page: 'settings', scheme: 'light', owner: 'EPIC-1-a', name: 'own.png' },
    ]);
  });

  it("gives a part its epic's look, seen at the epic's path", async () => {
    const deps = setup(
      { 'EPIC-1': ['look.png'] },
      { 'EPIC-1': [{ page: 'backlogs', picture: '/work/brief/attachments/look.png' }] },
    );
    const looks = await approvedLooks(PART, deps);
    expect(looks).toEqual([{ page: 'backlogs', scheme: 'light', owner: 'EPIC-1', name: 'look.png' }]);
    expect(lookPicturePath(PART, looks[0])).toBe('/work/brief/epics/EPIC-1/attachments/look.png');
  });

  it("keeps every picture of a page, the nearest run's first, each file once, and the result being checked in place of the stored one", async () => {
    const deps = setup(
      { 'EPIC-1': ['far.png', 'panel.png'], 'EPIC-1-a': ['near.png'] },
      {
        'EPIC-1': [
          { page: 'backlogs', picture: '/work/brief/attachments/far.png' },
          { page: 'backlogs', picture: '/work/brief/attachments/panel.png' },
          { page: 'backlogs', picture: '/work/brief/attachments/panel.png' },
        ],
        'EPIC-1-a': [{ page: 'backlogs', picture: '/work/brief/attachments/stale.png' }],
      },
    );
    const own = [{ page: 'backlogs', picture: '/work/brief/attachments/near.png' }];
    expect(await approvedLooks(PART, deps, own)).toEqual([
      { page: 'backlogs', scheme: 'light', owner: 'EPIC-1-a', name: 'near.png' },
      { page: 'backlogs', scheme: 'light', owner: 'EPIC-1', name: 'far.png' },
      { page: 'backlogs', scheme: 'light', owner: 'EPIC-1', name: 'panel.png' },
    ]);
    expect((await approvedLooks(PART, deps, [])).map((look) => look.name)).toEqual(['far.png', 'panel.png']);
  });

  it('carries the state and the size of a drawn look to the run that names it', async () => {
    const drawn = { page: 'backlogs', picture: '/work/brief/attachments/menu.png', scheme: 'dark' as const };
    const deps = setup(
      { 'EPIC-1': ['menu.png'] },
      { 'EPIC-1': [{ ...drawn, state: 'menu-open', width: 390, height: 844 }] },
    );
    expect(await approvedLooks(EPIC, deps)).toEqual([
      {
        page: 'backlogs',
        scheme: 'dark',
        owner: 'EPIC-1',
        name: 'menu.png',
        state: 'menu-open',
        width: 390,
        height: 844,
      },
    ]);
  });

  it("carries the state and the size of an epic's drawn look to its part, seen at the epic's path", async () => {
    const deps = setup(
      { 'EPIC-1': ['open.png'] },
      {
        'EPIC-1': [
          { page: 'backlogs', picture: '/work/brief/attachments/open.png', state: 'open', width: 1440, height: 900 },
        ],
      },
    );
    const looks = await approvedLooks(PART, deps);
    expect(looks).toEqual([
      { page: 'backlogs', scheme: 'light', owner: 'EPIC-1', name: 'open.png', state: 'open', width: 1440, height: 900 },
    ]);
    expect(lookPicturePath(PART, looks[0])).toBe('/work/brief/epics/EPIC-1/attachments/open.png');
  });

  it("gives a person's look no state, width or height key, and gives the look of a page no screens name", async () => {
    const deps = setup(
      { 'EPIC-1': ['look.png'] },
      {
        'EPIC-1': [
          { page: 'backlogs', picture: '/work/brief/attachments/look.png' },
          { page: 'new-page', picture: '/work/brief/attachments/look.png', state: 'open' },
        ],
      },
    );
    const looks = await approvedLooks(EPIC, deps);
    expect(looks[0]).toStrictEqual({ page: 'backlogs', scheme: 'light', owner: 'EPIC-1', name: 'look.png' });
    expect(looks[1]).toStrictEqual({
      page: 'new-page',
      scheme: 'light',
      owner: 'EPIC-1',
      name: 'look.png',
      state: 'open',
    });
  });

  it('drops a picture that is no file, and gives nothing for a run with no looks', async () => {
    const deps = setup(
      { 'EPIC-1': ['look.png'] },
      { 'EPIC-1': [{ page: 'backlogs', picture: '/work/brief/attachments/missing.png' }] },
    );
    expect(await approvedLooks(EPIC, deps)).toEqual([]);
    expect(await approvedLooks(PART, setup({}, {}))).toEqual([]);
  });
});

describe('heldLooks', () => {
  const WORKER = { key: 'EPIC-1-a', parentRunId: 1, files: '["src/app.ts"]' };
  const EPIC_RUN = { key: 'EPIC-1', parentRunId: null, files: '["src/app.ts"]' };

  it("holds a part its epic's look only for a page its brief names", async () => {
    const deps = setup(
      { 'EPIC-1': ['look.png', 'cart.png'] },
      {
        'EPIC-1': [
          { page: 'backlogs', picture: '/work/brief/attachments/look.png' },
          { page: 'cart', picture: '/work/brief/attachments/cart.png' },
        ],
      },
      { 'EPIC-1-a': ['backlogs'] },
    );
    expect((await heldLooks(deps, WORKER, [], [])).map((look) => look.page)).toEqual(['backlogs']);
  });

  it('holds a part its own looks, whatever its brief names', async () => {
    const deps = setup(
      { 'EPIC-1-a': ['own.png'] },
      { 'EPIC-1-a': [{ page: 'cart', picture: '/work/brief/attachments/own.png' }] },
    );
    expect((await heldLooks(deps, WORKER, [], [])).map((look) => look.page)).toEqual(['cart']);
  });

  it('holds an epic every look of its own, whatever its brief names', async () => {
    const deps = setup(
      { 'EPIC-1': ['look.png', 'cart.png'] },
      {
        'EPIC-1': [
          { page: 'backlogs', picture: '/work/brief/attachments/look.png' },
          { page: 'cart', picture: '/work/brief/attachments/cart.png' },
        ],
      },
    );
    expect((await heldLooks(deps, EPIC_RUN, [], [])).map((look) => look.page)).toEqual(['backlogs', 'cart']);
  });
});

describe('resolvePicture', () => {
  it.each([
    ['/work/brief/attachments/own.png', { owner: 'EPIC-1-a', name: 'own.png' }],
    ['/work/brief/epics/EPIC-1/attachments/look.png', { owner: 'EPIC-1', name: 'look.png' }],
    ['/work/brief/images/plan/1/own.png', null],
    ['/work/brief/attachments/missing.png', null],
    ['/work/brief/epics/EPIC-2/attachments/look.png', null],
    ['/work/brief/attachments/sub/own.png', null],
    ['/work/brief/attachments/../own.png', null],
    ['', null],
  ])('resolves %j for a part', async (path, expected) => {
    const deps = setup({ 'EPIC-1-a': ['own.png'], 'EPIC-1': ['look.png'], 'EPIC-2': ['look.png'] }, {});
    expect(await resolvePicture(deps, PART, path)).toEqual(expected);
  });
});
