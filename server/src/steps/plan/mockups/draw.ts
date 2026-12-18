import { mkdir, rm, writeFile } from 'fs/promises';
import { dirname, join } from 'path';
import type { PlanMockup } from '../../../agent-result/definitions/plan/plan';
import type { EnvironmentConfig } from '../../../environment/image/manifest-types';
import type { ModelStepContext } from '../../agent-step';
import type { DrawnMockup, PlanVisit } from '../visit-state';
import { freeOfLinks } from './worktree-path';
import { designFiles } from '../../shared/screens/design-files';
import type { ScreenCapture } from '../../shared/screens/screen-capture';

/** What a render of the plan step is for: the run, the visit it is shown under and the worktree it reads. */
export interface MockupRender {
  capture: ScreenCapture;
  key: string;
  round: string;
  environment: EnvironmentConfig;
  /** Host path of the worktree. */
  tree: string;
}

/** The render of a plan visit, or none for a project without screens. One round for every picture of the visit. */
export function mockupRender(capture: ScreenCapture, ctx: ModelStepContext, visit: PlanVisit): MockupRender | null {
  const { environment, mounts } = visit;
  if (!environment || !mounts[0]) return null;
  return {
    capture,
    key: ctx.opened.run.key,
    round: visit.round,
    environment,
    tree: mounts[0].hostPath,
  };
}

/** Removes the committed file of a mockup from the worktree, where the run's commit carries the removal. A file already gone stays gone. */
async function removeMockup(tree: string, html: string): Promise<void> {
  await rm(join(tree, html), { force: true });
}

/**
 * Writes each mockup of the result to the worktree, where the run's commit carries it, and renders it; a mockup the
 * result names as removed is removed from the worktree and not rendered. A page that
 * rendered and failed is an error line with its log for the agent. An unreachable renderer throws, so the step
 * waits for it.
 */
export async function drawMockups(
  render: MockupRender,
  mockups: PlanMockup[],
): Promise<{ drawn: DrawnMockup[]; errors: string[] }> {
  const drawn: DrawnMockup[] = [];
  const errors: string[] = [];
  for (const mockup of mockups) {
    const html = designFiles(render.environment).mockupPath(mockup.screen);
    if (!(await freeOfLinks(render.tree, html))) {
      errors.push(`mockups: ${html} goes through a symbolic link. Write the mockup as a plain file.`);
      continue;
    }
    if (mockup.change === 'removed') {
      await removeMockup(render.tree, html);
      continue;
    }
    await mkdir(dirname(join(render.tree, html)), { recursive: true });
    await writeFile(join(render.tree, html), mockup.html);
    const result = await render.capture.renderMockup({
      key: render.key,
      step: 'plan',
      round: render.round,
      environment: render.environment,
      tree: render.tree,
      screen: mockup.screen,
      html,
      kind: 'mockup',
    });
    if (result.ok) {
      drawn.push({ mockup, images: result.images });
    } else {
      errors.push(`mockups: the mockup of "${mockup.screen}" (${html}) failed to render. Fix the page.\n${result.log}`);
    }
  }
  return { drawn, errors };
}
