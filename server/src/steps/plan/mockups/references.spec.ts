import { mkdirSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { join } from 'path';
import { renderReferences } from './references';
import { mockupRenderIn, SCREENS_ENVIRONMENT } from './mockups.spec-helpers';

describe('rendering the references of a plan', () => {
  const made = mockupRenderIn();
  beforeEach(() => {
    made.capture.mockupCalls.length = 0;
    made.capture.failWith = null;
    mkdirSync(join(made.render.tree, 'design/mockups'), { recursive: true });
    rmSync(join(made.render.tree, 'design/mockups/overview.html'), { force: true });
    writeFileSync(join(made.render.tree, 'design/mockups/overview.html'), '<html></html>');
  });
  afterAll(made.remove);

  it('renders the committed mockup of a recorded page as a reference under the visit', async () => {
    await renderReferences(made.render, ['overview'], []);
    expect(made.capture.mockupCalls).toEqual([
      expect.objectContaining({
        step: 'plan',
        round: '7',
        screen: 'overview',
        html: 'design/mockups/overview.html',
        kind: 'reference',
      }),
    ]);
  });

  it('says which committed mockup did not render, so that nobody expects its reference', async () => {
    made.capture.failWith = 'font did not load: Plex Sans';
    const missed = await renderReferences(made.render, ['overview'], []);
    expect(missed).toEqual([expect.stringContaining('mockup of overview did not render')]);
    expect(missed[0]).toContain('font did not load: Plex Sans');
  });

  it('renders nothing for a recorded page without a mockup, no recorded page or a screen drawn in this plan', async () => {
    await renderReferences(made.render, ['settings'], []);
    await renderReferences(made.render, [], []);
    await renderReferences(made.render, ['overview'], ['overview']);
    expect(made.capture.mockupCalls).toEqual([]);
  });

  it('renders nothing for a page with an approved picture, which is its one reference, and renders the others as before', async () => {
    await renderReferences(made.render, ['overview'], [], ['overview']);
    expect(made.capture.mockupCalls).toEqual([]);
    await renderReferences(made.render, ['overview'], [], ['settings']);
    expect(made.capture.mockupCalls.map((call) => call.screen)).toEqual(['overview']);
  });

  it('renders nothing for a page the brief did not name, although its mockup is committed', async () => {
    await renderReferences(made.render, ['settings'], []);
    expect(made.capture.mockupCalls).toEqual([]);
  });

  it('renders nothing for a mockup that is a symbolic link', async () => {
    const real = join(made.render.tree, 'real.html');
    writeFileSync(real, '<html></html>');
    rmSync(join(made.render.tree, 'design/mockups/overview.html'));
    symlinkSync(real, join(made.render.tree, 'design/mockups/overview.html'));
    await renderReferences(made.render, ['overview'], []);
    expect(made.capture.mockupCalls).toEqual([]);
  });

  it('renders nothing for a project without screens', async () => {
    const environment = { ...SCREENS_ENVIRONMENT, screens: undefined };
    await renderReferences({ ...made.render, environment }, ['overview'], []);
    expect(made.capture.mockupCalls).toEqual([]);
  });
});
