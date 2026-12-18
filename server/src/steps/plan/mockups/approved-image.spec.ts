import { mkdirSync, mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import type { PlanResult } from '../../../agent-result/definitions/plan/plan';
import { AppConfig } from '../../../config/env/env';
import { testEnv } from '../../../config/env/env.spec-helpers';
import type { ScreensConfig } from '../../../environment/image/manifest-types';
import type { DocumentRepository } from '../../../history/documents/document.repository';
import type { RunEntity } from '../../../history/entities';
import { attachmentsDir } from '../../../history/files/run-paths';
import { ARTIFACTS } from '../../contract/artifacts';
import { looksErrors } from './approved-image';

const EPIC = { id: 1, key: 'EPIC-1', parentRunId: null } as RunEntity;
const PART = { id: 2, key: 'EPIC-1-a', parentRunId: 1 } as RunEntity;
const SCREENS = {
  serve: 'npm start',
  url: 'http://localhost:3000',
  pages: [
    { name: 'backlogs', path: '/backlogs', sizes: [{ width: 20, height: 10 }] },
    { name: 'settings', path: '/settings', sizes: [{ width: 20, height: 10 }] },
  ],
} as ScreensConfig;
const html = '<html></html>';

function setup(epicLooks: { page: string; picture: string; scheme: 'light' | 'dark' }[] = []) {
  const config = new AppConfig(testEnv({ SWARMLOOP_ROOT: mkdtempSync(join(tmpdir(), 'swarmloop-looks-check-')) }));
  for (const [owner, name] of [
    ['EPIC-1', 'look.png'],
    ['EPIC-1-a', 'own.png'],
  ]) {
    mkdirSync(attachmentsDir(config, owner), { recursive: true });
    writeFileSync(join(attachmentsDir(config, owner), name), 'png');
  }
  const documents = {
    latestBody: async (key: string) =>
      key === 'EPIC-1' && epicLooks.length > 0
        ? ARTIFACTS.planResult.format({
            summary: [],
            plan: ['Do it'],
            questions: [],
            approvedLooks: epicLooks,
          } as never)
        : null,
  } as unknown as DocumentRepository;
  const runs = { findById: async (id: number) => (id === 1 ? EPIC : null) };
  return { config, documents, runs };
}

function result(patch: Partial<PlanResult>): PlanResult {
  return { summary: [], plan: ['Do it'], questions: [], covers: [], contract: [], tasks: [], keep: [], ...patch };
}

describe('looksErrors', () => {
  it('lets a look through that names an attachment of the run or of its epic, for a page of the project', async () => {
    const own = result({
      approvedLooks: [{ page: 'settings', picture: '/work/brief/attachments/own.png', scheme: 'light' as const }],
    });
    expect(await looksErrors(own, PART, setup(), SCREENS)).toEqual([]);
    const epic = result({
      approvedLooks: [
        { page: 'backlogs', picture: '/work/brief/epics/EPIC-1/attachments/look.png', scheme: 'light' as const },
      ],
    });
    expect(await looksErrors(epic, PART, setup(), SCREENS)).toEqual([]);
  });

  it('lets a page name several pictures, the whole page and its pieces', async () => {
    const looks = [
      { page: 'backlogs', picture: '/work/brief/attachments/own.png', scheme: 'light' as const },
      { page: 'backlogs', picture: '/work/brief/epics/EPIC-1/attachments/look.png', scheme: 'light' as const },
    ];
    expect(await looksErrors(result({ approvedLooks: looks }), PART, setup(), SCREENS)).toEqual([]);
  });

  it('refuses a picture that is no attached file, and a page that is not a screen of the project', async () => {
    const looks = [
      { page: 'backlogs', picture: '/work/brief/attachments/nope.png', scheme: 'light' as const },
      { page: 'billing', picture: '/work/brief/attachments/own.png', scheme: 'light' as const },
      { page: 'settings', picture: '/work/brief/images/plan/1/own.png', scheme: 'light' as const },
    ];
    expect(await looksErrors(result({ approvedLooks: looks }), PART, setup(), SCREENS)).toEqual([
      'approvedLooks: /work/brief/attachments/nope.png is not a file attached to this task or its epic; name a picture from the Attachments section',
      "approvedLooks: billing is not a page of the project's screens (backlogs, settings)",
      'approvedLooks: /work/brief/images/plan/1/own.png is not a file attached to this task or its epic; name a picture from the Attachments section',
    ]);
  });

  it('refuses a look with no scheme, and a scheme that the project does not draw', async () => {
    const picture = '/work/brief/attachments/own.png';
    const looks = [
      { page: 'settings', picture },
      { page: 'backlogs', picture, scheme: 'dark' as const },
    ];
    expect(await looksErrors(result({ approvedLooks: looks }), PART, setup(), SCREENS)).toEqual([
      `approvedLooks: ${picture} names no scheme; name the scheme it shows, one of: light`,
      "approvedLooks: dark is not a scheme of the project's screens (light)",
    ]);
  });

  it('accepts a dark look when the project draws both schemes', async () => {
    const both = { ...SCREENS, schemes: ['light', 'dark'] } as ScreensConfig;
    const look = { page: 'settings', picture: '/work/brief/attachments/own.png', scheme: 'dark' as const };
    expect(await looksErrors(result({ approvedLooks: [look] }), PART, setup(), both)).toEqual([]);
  });

  it('refuses a mockup for a page that has an approved picture, the plan own or the epic', async () => {
    const mockups = [
      { screen: 'backlogs', change: 'new' as const, html },
      { screen: 'settings', change: 'new' as const, html },
    ];
    const own = result({
      mockups,
      approvedLooks: [{ page: 'backlogs', picture: '/work/brief/attachments/own.png', scheme: 'light' as const }],
    });
    const expected = ['mockups: backlogs has an approved picture, which is its mockup; send no mockup for it'];
    expect(await looksErrors(own, PART, setup(), SCREENS)).toEqual(expected);
    const epicLook = [{ page: 'backlogs', picture: '/work/brief/attachments/look.png', scheme: 'light' as const }];
    expect(await looksErrors(result({ mockups }), PART, setup(epicLook), SCREENS)).toEqual(expected);
  });

  it('asks nothing of a plan that names no look', async () => {
    expect(
      await looksErrors(result({ mockups: [{ screen: 'backlogs', change: 'new', html }] }), PART, setup(), SCREENS),
    ).toEqual([]);
  });
});
