import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import type { PlanResult } from '../../../agent-result/definitions/plan/plan';
import type { AppConfig } from '../../../config/env/env';
import { FakeClock } from '../../../core/fake-clock.spec-helpers';
import type { DocumentRepository } from '../../../history/documents/document.repository';
import type { RunEntity } from '../../../history/entities';
import { AttachmentStore } from '../../../history/files/attachment-store';
import { attachmentsDir, imagesDir } from '../../../history/files/run-paths';
import { ARTIFACTS } from '../../contract/artifacts';
import { approvedDrawings, type ApprovedDrawingsDeps } from './approved-drawings';
import { PART_RUN, looksDepsIn } from './drawings.spec-helpers';

const RUN = { id: 3, key: 'PROJ-1', parentRunId: null } as RunEntity;
const ATTACHED = '/work/brief/attachments';

function planOf(patch: Partial<PlanResult>): PlanResult {
  return { summary: [], plan: ['Do it'], questions: [], covers: [], contract: [], tasks: [], keep: [], ...patch };
}

/**
 * The deps of a run's drawn pictures: the plan results it stored, the renders of each round in its images folder, and
 * the pictures the epics above hold (`held`, `plans`), read as `picturedPages` reads them.
 */
function depsIn(options: {
  key?: string;
  stored?: PlanResult[];
  renders?: Record<string, Record<string, string>>;
  held?: Record<string, string[]>;
  plans?: Record<string, NonNullable<PlanResult['approvedLooks']>>;
}) {
  const looks = looksDepsIn(options.held ?? {}, options.plans ?? {});
  const { config } = looks;
  for (const [round, files] of Object.entries(options.renders ?? {})) {
    const folder = join(imagesDir(config, options.key ?? RUN.key), 'plan', round);
    mkdirSync(folder, { recursive: true });
    for (const [name, text] of Object.entries(files)) {
      writeFileSync(join(folder, name), text);
    }
  }
  const documents = {
    ...looks.documents,
    bodiesOfKind: async () => (options.stored ?? []).map((result) => ARTIFACTS.planResult.format(planOf(result))),
  } as unknown as DocumentRepository;
  const files = new AttachmentStore(config, new FakeClock());
  return { config, deps: { config, runs: looks.runs, documents, files } as ApprovedDrawingsDeps };
}

function attached(config: AppConfig, key: string): string[] {
  return readdirSync(attachmentsDir(config, key)).sort();
}

describe('approvedDrawings', () => {
  it('copies each render of the latest drawing of a page and state into the attachments, and names each as an approved look', async () => {
    const { config, deps } = depsIn({
      stored: [
        planOf({ drawings: [{ page: 'home', html: 'first' }] }),
        planOf({
          drawings: [
            { page: 'home', html: 'second' },
            { page: 'home', state: 'menu-open', html: 'menu' },
          ],
        }),
      ],
      renders: {
        '7': {
          'drawing-home-1440x900-light.png': 'wide',
          'drawing-home-390x844-dark.png': 'narrow',
          'drawing-home--menu-open-1440x900-light.png': 'open',
        },
      },
    });
    const looks = await approvedDrawings(deps, RUN, undefined);
    expect(looks).toHaveLength(3);
    expect(looks).toEqual(
      expect.arrayContaining([
        {
          page: 'home',
          picture: `${ATTACHED}/drawn-home-1440x900-light.png`,
          scheme: 'light',
          width: 1440,
          height: 900,
        },
        { page: 'home', picture: `${ATTACHED}/drawn-home-390x844-dark.png`, scheme: 'dark', width: 390, height: 844 },
        {
          page: 'home',
          state: 'menu-open',
          picture: `${ATTACHED}/drawn-home--menu-open-1440x900-light.png`,
          scheme: 'light',
          width: 1440,
          height: 900,
        },
      ]),
    );
    expect(attached(config, RUN.key)).toEqual([
      'drawn-home--menu-open-1440x900-light.png',
      'drawn-home-1440x900-light.png',
      'drawn-home-390x844-dark.png',
    ]);
    expect(readFileSync(join(attachmentsDir(config, RUN.key), 'drawn-home-390x844-dark.png'), 'utf8')).toBe('narrow');
  });

  it('takes each render from the newest round that holds it', async () => {
    const { config, deps } = depsIn({
      stored: [planOf({ drawings: [{ page: 'home', html: 'h' }] })],
      renders: {
        '6': { 'drawing-home-1440x900-light.png': 'old' },
        '7': { 'drawing-home-1440x900-light.png': 'new' },
      },
    });
    await approvedDrawings(deps, RUN, undefined);
    expect(readFileSync(join(attachmentsDir(config, RUN.key), 'drawn-home-1440x900-light.png'), 'utf8')).toBe('new');
  });

  it('gives a page no render of a page whose name it starts with', async () => {
    const { deps } = depsIn({
      stored: [
        planOf({
          drawings: [
            { page: 'run', html: 'r' },
            { page: 'run-board', html: 'b' },
          ],
        }),
      ],
      renders: { '7': { 'drawing-run-board-1440x900-light.png': 'board' } },
    });
    const looks = await approvedDrawings(deps, RUN, undefined);
    expect(looks.map((look) => look.page)).toEqual(['run-board']);
  });

  it('gives no look to a page the own look names, nor to a page an epic above has a look for', async () => {
    const renders = {
      '7': { 'drawing-home-1440x900-light.png': 'h', 'drawing-settings-1440x900-light.png': 's' },
    };
    const stored = [
      planOf({
        drawings: [
          { page: 'home', html: 'h' },
          { page: 'settings', html: 's' },
        ],
      }),
    ];
    const own = [{ page: 'home', picture: `${ATTACHED}/own.png`, scheme: 'light' as const }];
    const { deps } = depsIn({ stored, renders });
    expect((await approvedDrawings(deps, RUN, own)).map((look) => look.page)).toEqual(['settings']);

    const part = depsIn({
      key: PART_RUN.key,
      stored,
      renders,
      held: { 'EPIC-1': ['look.png'] },
      plans: { 'EPIC-1': [{ page: 'home', picture: `${ATTACHED}/look.png`, scheme: 'light' }] },
    });
    const looks = await approvedDrawings(part.deps, PART_RUN, undefined);
    expect(looks.map((look) => look.page)).toEqual(['settings']);
  });

  it('gives no look to a drawing with no render, and none when nothing was drawn', async () => {
    const { deps } = depsIn({
      stored: [planOf({ drawings: [{ page: 'settings', html: 's' }] })],
    });
    expect(await approvedDrawings(deps, RUN, undefined)).toEqual([]);
    const none = depsIn({});
    expect(await approvedDrawings(none.deps, RUN, undefined)).toEqual([]);
  });

  it('takes the drawings of the visit that is done, which no stored plan result holds yet', async () => {
    const { deps } = depsIn({ renders: { '7': { 'drawing-home-1440x900-light.png': 'h' } } });
    const looks = await approvedDrawings(deps, RUN, undefined, [{ page: 'home', html: 'h' }]);
    expect(looks).toEqual([
      { page: 'home', picture: `${ATTACHED}/drawn-home-1440x900-light.png`, scheme: 'light', width: 1440, height: 900 },
    ]);
  });

  it('returns the same entries on a replayed call, and changes nothing', async () => {
    const { config, deps } = depsIn({
      stored: [planOf({ drawings: [{ page: 'home', html: 'h' }] })],
      renders: { '7': { 'drawing-home-1440x900-light.png': 'h' } },
    });
    const first = await approvedDrawings(deps, RUN, undefined);
    expect(await approvedDrawings(deps, RUN, undefined)).toEqual(first);
    expect(attached(config, RUN.key)).toEqual(['drawn-home-1440x900-light.png']);
  });
});
