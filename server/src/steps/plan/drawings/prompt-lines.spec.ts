import { drawingPromptLines, pagesToDraw } from './prompt-lines';
import { DRAWINGS_ENVIRONMENT, EPIC_RUN, PART_RUN, looksDepsIn } from './drawings.spec-helpers';

const PICTURE = '/work/brief/attachments/look.png';
const BASELINE = { paths: ['/work/brief/images/plan/7/overview-20x10-light.png'], failure: null };

describe('pagesToDraw', () => {
  it('offers a page the brief checks that has no approved picture', async () => {
    const deps = looksDepsIn({}, {});
    expect(await pagesToDraw(['overview', 'settings'], EPIC_RUN, deps)).toEqual(['overview', 'settings']);
  });

  it('drops a page with a picture the person attached to the run', async () => {
    const deps = looksDepsIn({ 'EPIC-1-a': ['look.png'] }, { 'EPIC-1-a': [{ page: 'overview', picture: PICTURE }] });
    expect(await pagesToDraw(['overview', 'settings'], PART_RUN, deps)).toEqual(['settings']);
  });

  it('drops a page its epic has a picture of, so a part draws nothing for it', async () => {
    const deps = looksDepsIn({ 'EPIC-1': ['look.png'] }, { 'EPIC-1': [{ page: 'overview', picture: PICTURE }] });
    expect(await pagesToDraw(['overview', 'settings'], PART_RUN, deps)).toEqual(['settings']);
  });

  it('does not offer a page the brief does not check', async () => {
    const deps = looksDepsIn({}, {});
    expect(await pagesToDraw(['settings'], EPIC_RUN, deps)).toEqual(['settings']);
  });
});

describe('drawingPromptLines', () => {
  it('are none for a project without screens', () => {
    const plain = { ...DRAWINGS_ENVIRONMENT, screens: undefined };
    expect(drawingPromptLines({ environment: plain, pages: ['overview'], baseline: BASELINE })).toEqual([]);
    expect(drawingPromptLines({ environment: undefined, pages: [], baseline: BASELINE })).toEqual([]);
  });

  it('name the design rules, and each page to draw with its sizes and schemes', () => {
    const lines = drawingPromptLines({ environment: DRAWINGS_ENVIRONMENT, pages: ['overview'], baseline: BASELINE });
    expect(lines.join('\n')).toContain('DESIGN.md');
    expect(lines).toContain('- overview: sizes 20x10, 390x844; schemes light, dark');
    expect(lines.join('\n')).not.toContain('settings');
  });

  it('say that no page is drawn when the pages to draw are empty', () => {
    const lines = drawingPromptLines({
      environment: DRAWINGS_ENVIRONMENT,
      pages: [],
      baseline: { paths: [], failure: null },
    });
    expect(lines).toContain('No page of this run is drawn.');
  });

  it('name the paths of the page as it is now, or the line of its failed capture', () => {
    const ok = drawingPromptLines({ environment: DRAWINGS_ENVIRONMENT, pages: ['overview'], baseline: BASELINE });
    expect(ok.join('\n')).toContain('/work/brief/images/plan/7/overview-20x10-light.png');
    const failed = drawingPromptLines({
      environment: DRAWINGS_ENVIRONMENT,
      pages: ['overview'],
      baseline: { paths: [], failure: 'The page as it is now could not be captured.' },
    });
    expect(failed).toContain('The page as it is now could not be captured.');
  });

  it('say the drawing is a file of the run and never of the repository, and name the fixture and the scene marker', () => {
    const text = drawingPromptLines({
      environment: DRAWINGS_ENVIRONMENT,
      pages: ['overview'],
      baseline: BASELINE,
    }).join('\n');
    expect(text).toContain('never a file of the repository');
    expect(text).toContain('fixture');
    expect(text).toContain('aria-busy="true"');
  });
});
