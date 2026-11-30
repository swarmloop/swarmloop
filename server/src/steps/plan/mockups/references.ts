import { existsSync } from 'fs';
import { join } from 'path';
import { designFiles } from '../../shared/screens/design-files';
import { touchedPages } from '../../shared/screens/touched-pages';
import { freeOfLinks } from './worktree-path';
import type { MockupRender } from './draw';

/**
 * Renders the committed mockup of every screen the plan's files touch, so that the steps after the plan and the
 * reviewer see it without asking. A screen drawn in this plan is its own draft and is skipped.
 */
export async function renderReferences(render: MockupRender, files: string[], drawnScreens: string[]): Promise<void> {
  const design = designFiles(render.environment);
  for (const page of touchedPages(render.environment.screens, files)) {
    const html = design.mockupPath(page.name);
    if (drawnScreens.includes(page.name) || !existsSync(join(render.tree, html))) continue;
    if (!(await freeOfLinks(render.tree, html))) continue;
    await render.capture.renderMockup({
      key: render.key,
      step: 'plan',
      round: render.round,
      environment: render.environment,
      tree: render.tree,
      screen: page.name,
      html,
      kind: 'reference',
    });
  }
}
