import { checkedPageLines, drawingPromptLines, pagesToDraw } from './prompt-lines';
import { DRAWINGS_ENVIRONMENT } from './drawings.spec-helpers';

const BASELINE = { paths: ['/work/brief/images/plan/7/overview-20x10-light.png'], failure: null };

describe('pagesToDraw', () => {
  it('offers every page the brief checks when no page has an approved look', () => {
    expect(pagesToDraw(['overview', 'settings'], [])).toEqual(['overview', 'settings']);
  });

  it('drops a page that has an approved look, so the plan draws nothing for it', () => {
    expect(pagesToDraw(['overview', 'settings'], [{ page: 'overview' }])).toEqual(['settings']);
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

  it('offer a page the screens lack at the default sizes and the schemes, so a task that adds it draws it', () => {
    const lines = drawingPromptLines({
      environment: DRAWINGS_ENVIRONMENT,
      pages: ['new-page'],
      baseline: BASELINE,
    });
    expect(lines).toContain('- new-page: sizes 1440x900, 390x844; schemes light, dark');
    expect(lines).not.toContain('No page of this run is drawn.');
  });

  it('leave out a page with an approved look when the brief also names a page the screens lack', () => {
    const pages = pagesToDraw(['overview', 'new-page'], [{ page: 'overview' }]);
    const lines = drawingPromptLines({ environment: DRAWINGS_ENVIRONMENT, pages, baseline: BASELINE });
    expect(lines).toContain('- new-page: sizes 1440x900, 390x844; schemes light, dark');
    expect(lines.join('\n')).not.toContain('- overview:');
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

describe('the plan prompt line of the pages a run checks', () => {
  it('lists the pages and says the plan adds none', () => {
    const [line] = checkedPageLines(DRAWINGS_ENVIRONMENT, ['run', 'settings']);
    expect(line).toContain('This run checks these pages: run, settings.');
    expect(line).toContain('Do not add a page the brief did not ask for');
    expect(line).toContain('names it in its description as a page to check');
  });

  it('says nothing is captured when the brief asks for none', () => {
    expect(checkedPageLines(DRAWINGS_ENVIRONMENT, [])).toEqual(['This run checks no page: nothing is captured.']);
  });

  it('adds nothing for a project without screens', () => {
    expect(checkedPageLines({ ...DRAWINGS_ENVIRONMENT, screens: undefined }, ['run'])).toEqual([]);
    expect(checkedPageLines(undefined, [])).toEqual([]);
  });
});
