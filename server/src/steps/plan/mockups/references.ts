import { existsSync } from 'fs';
import { join } from 'path';
import { designFiles } from '../../shared/screens/design-files';
import { checkedPages } from '../../shared/screens/checked-pages';
import { freeOfLinks } from './worktree-path';
import type { MockupRender } from './draw';

/**
 * Renders the committed mockup of every page the brief asked to check, so that the steps after the plan and the
 * reviewer see it without asking. A screen drawn in this plan is its own draft and is skipped, and so is a page with an approved picture, which is its one reference. Returns a line for each
 * mockup that did not render, so the steps after the plan are told they have no reference of it.
 */
export async function renderReferences(
  render: MockupRender,
  names: string[],
  drawnScreens: string[],
  pictured: readonly string[] = [],
): Promise<string[]> {
  const design = designFiles(render.environment);
  const missed: string[] = [];
  for (const page of checkedPages(render.environment.screens, names)) {
    const html = design.mockupPath(page.name);
    if (drawnScreens.includes(page.name) || pictured.includes(page.name) || !existsSync(join(render.tree, html)))
      continue;
    if (!(await freeOfLinks(render.tree, html))) continue;
    const done = await render.capture.renderMockup({
      key: render.key,
      step: 'plan',
      round: render.round,
      environment: render.environment,
      tree: render.tree,
      screen: page.name,
      html,
      kind: 'reference',
    });
    if (!done.ok) {
      missed.push(`The committed mockup of ${page.name} did not render, so no reference of it was kept: ${done.log}`);
    }
  }
  return missed;
}
