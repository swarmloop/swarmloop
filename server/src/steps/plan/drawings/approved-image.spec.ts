import type { PlanResult } from '../../../agent-result/definitions/plan/plan';
import type { ScreensConfig } from '../../../environment/image/manifest-types';
import { PART_RUN, looksDepsIn } from './drawings.spec-helpers';
import { looksErrors } from './approved-image';

const SCREENS = {
  serve: 'npm start',
  url: 'http://localhost:3000',
  pages: [
    { name: 'backlogs', path: '/backlogs', sizes: [{ width: 20, height: 10 }] },
    { name: 'settings', path: '/settings', sizes: [{ width: 20, height: 10 }] },
  ],
} as ScreensConfig;

/** The attachments of the epic and of its part, and the looks the epic's stored plan names. */
function setup(epicLooks: { page: string; picture: string; scheme: 'light' | 'dark' }[] = []) {
  return looksDepsIn(
    { 'EPIC-1': ['look.png'], 'EPIC-1-a': ['own.png'] },
    epicLooks.length > 0 ? { 'EPIC-1': epicLooks } : {},
  );
}

function result(patch: Partial<PlanResult>): PlanResult {
  return { summary: [], plan: ['Do it'], questions: [], covers: [], contract: [], tasks: [], keep: [], ...patch };
}

describe('looksErrors', () => {
  it('lets a look through that names an attachment of the run or of its epic, for a page of the project', async () => {
    const own = result({
      approvedLooks: [{ page: 'settings', picture: '/work/brief/attachments/own.png', scheme: 'light' as const }],
    });
    expect(await looksErrors(own, PART_RUN, setup(), SCREENS, [])).toEqual([]);
    const epic = result({
      approvedLooks: [
        { page: 'backlogs', picture: '/work/brief/epics/EPIC-1/attachments/look.png', scheme: 'light' as const },
      ],
    });
    expect(await looksErrors(epic, PART_RUN, setup(), SCREENS, [])).toEqual([]);
  });

  it('lets a page name several pictures, the whole page and its pieces', async () => {
    const looks = [
      { page: 'backlogs', picture: '/work/brief/attachments/own.png', scheme: 'light' as const },
      { page: 'backlogs', picture: '/work/brief/epics/EPIC-1/attachments/look.png', scheme: 'light' as const },
    ];
    expect(await looksErrors(result({ approvedLooks: looks }), PART_RUN, setup(), SCREENS, [])).toEqual([]);
  });

  it('refuses a picture that is no attached file, and a page that is not a screen of the project', async () => {
    const looks = [
      { page: 'backlogs', picture: '/work/brief/attachments/nope.png', scheme: 'light' as const },
      { page: 'billing', picture: '/work/brief/attachments/own.png', scheme: 'light' as const },
      { page: 'settings', picture: '/work/brief/images/plan/1/own.png', scheme: 'light' as const },
    ];
    expect(await looksErrors(result({ approvedLooks: looks }), PART_RUN, setup(), SCREENS, [])).toEqual([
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
    expect(await looksErrors(result({ approvedLooks: looks }), PART_RUN, setup(), SCREENS, [])).toEqual([
      `approvedLooks: ${picture} names no scheme; name the scheme it shows, one of: light`,
      "approvedLooks: dark is not a scheme of the project's screens (light)",
    ]);
  });

  it('accepts a dark look when the project draws both schemes', async () => {
    const both = { ...SCREENS, schemes: ['light', 'dark'] } as ScreensConfig;
    const look = { page: 'settings', picture: '/work/brief/attachments/own.png', scheme: 'dark' as const };
    expect(await looksErrors(result({ approvedLooks: [look] }), PART_RUN, setup(), both, [])).toEqual([]);
  });

  it('accepts a page the screens lack when the plan items add the environment file, and refuses it otherwise', async () => {
    const picture = '/work/brief/attachments/own.png';
    const look = { page: 'billing', picture, scheme: 'light' as const };
    const adding = result({
      plan: ['Add the page - files: .swarmloop.json - proof: a.spec.ts'],
      approvedLooks: [look],
    });
    expect(await looksErrors(adding, PART_RUN, setup(), SCREENS, [])).toEqual([]);
    expect(await looksErrors(result({ approvedLooks: [look] }), PART_RUN, setup(), SCREENS, [])).toEqual([
      "approvedLooks: billing is not a page of the project's screens (backlogs, settings)",
    ]);
  });

  it('refuses a width or a height given alone, and accepts a width and a height together', async () => {
    const picture = '/work/brief/attachments/own.png';
    const looks = [
      { page: 'settings', picture, scheme: 'light' as const, width: 1440 },
      { page: 'backlogs', picture, scheme: 'light' as const, height: 900 },
      { page: 'settings', picture, scheme: 'light' as const, width: 1440, height: 900 },
    ];
    const alone = `approvedLooks: ${picture} gives a width or a height alone; give both, or neither`;
    expect(await looksErrors(result({ approvedLooks: looks }), PART_RUN, setup(), SCREENS, [])).toEqual([alone, alone]);
  });

  it('asks nothing of a plan that names no look', async () => {
    expect(await looksErrors(result({}), PART_RUN, setup(), SCREENS, [])).toEqual([]);
  });
});
