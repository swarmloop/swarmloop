import { FakeScreenCapture } from '../../../testing/fakes/fake-screen-capture';
import type { ModelStepContext } from '../../agent-step';
import { approvedLooks, type ApprovedLook } from '../../shared/screens/approved-looks';
import type { PlanVisit } from '../visit-state';
import { DRAWINGS_ENVIRONMENT, PART_RUN, looksDepsIn } from './drawings.spec-helpers';
import { drawingOf, drawingRender } from './visit-pictures';

const PICTURE = '/work/brief/attachments/look.png';
const CTX = { opened: { run: PART_RUN } } as unknown as ModelStepContext;
const MOUNTS = [{ hostPath: '/data/worktrees/EPIC-1-a/demo', containerPath: '/work/demo' }];

/** A visit that names the pages the brief checks, with the screens of DRAWINGS_ENVIRONMENT and no approved looks. */
function visitOf(
  patch: Partial<Pick<PlanVisit, 'environment' | 'mounts' | 'checkPages'>> & { looks?: ApprovedLook[] } = {},
) {
  return {
    environment: DRAWINGS_ENVIRONMENT,
    mounts: MOUNTS,
    round: '3',
    checkPages: ['overview'],
    looks: [],
    ...patch,
  };
}

describe('drawingRender', () => {
  it('builds the render of the visit from its run, round, environment and first worktree', () => {
    const capture = new FakeScreenCapture(null as never);
    const render = drawingRender({ capture, config: null as never }, CTX, visitOf());
    expect(render).toMatchObject({
      key: 'EPIC-1-a',
      round: '3',
      environment: DRAWINGS_ENVIRONMENT,
      tree: '/data/worktrees/EPIC-1-a/demo',
    });
  });

  it('is none for a project without screens and for a visit with no worktree', () => {
    const deps = { capture: null as never, config: null as never };
    expect(drawingRender(deps, CTX, visitOf({ environment: undefined }))).toBeNull();
    expect(drawingRender(deps, CTX, visitOf({ mounts: [] }))).toBeNull();
  });
});

describe('drawingOf', () => {
  it('draws the checked pages minus the ones an epic above has a picture of, and captures their baseline', async () => {
    const looks = looksDepsIn({ 'EPIC-1': ['look.png'] }, { 'EPIC-1': [{ page: 'overview', picture: PICTURE }] });
    const capture = new FakeScreenCapture(looks.config);
    const pictured = await approvedLooks(PART_RUN, looks);
    const drawing = await drawingOf(
      { capture, config: looks.config },
      CTX,
      visitOf({ checkPages: ['overview', 'settings'], looks: pictured }),
    );
    expect(drawing.pages).toEqual(['settings']);
    expect(capture.pageCalls).toEqual([expect.objectContaining({ step: 'plan', pages: ['settings'] })]);
    expect(drawing.baseline.paths).toEqual(
      expect.arrayContaining(['/work/brief/images/plan/baseline/settings-20x10-light.png']),
    );
  });

  it('hands the answers the brief names to the baseline capture', async () => {
    const looks = looksDepsIn({}, {});
    const capture = new FakeScreenCapture(looks.config);
    const named = [{ page: 'overview', method: 'GET', path: '/api/gone', status: 404 as const }];
    await drawingOf({ capture, config: looks.config }, CTX, { ...visitOf(), named });
    expect(capture.pageCalls).toEqual([expect.objectContaining({ step: 'plan', named })]);
  });

  it('captures no baseline when no page is drawn', async () => {
    const looks = looksDepsIn({ 'EPIC-1': ['look.png'] }, { 'EPIC-1': [{ page: 'overview', picture: PICTURE }] });
    const capture = new FakeScreenCapture(looks.config);
    const pictured = await approvedLooks(PART_RUN, looks);
    const drawing = await drawingOf({ capture, config: looks.config }, CTX, visitOf({ looks: pictured }));
    expect(drawing).toEqual({ pages: [], baseline: { paths: [], failure: null } });
    expect(capture.pageCalls).toEqual([]);
  });

  it('draws no page and captures nothing for a project without screens', async () => {
    const looks = looksDepsIn({}, {});
    const capture = new FakeScreenCapture(looks.config);
    const drawing = await drawingOf(
      { capture, config: looks.config },
      CTX,
      visitOf({ environment: undefined, checkPages: [] }),
    );
    expect(drawing).toEqual({ pages: [], baseline: { paths: [], failure: null } });
    expect(capture.pageCalls).toEqual([]);
  });
});
