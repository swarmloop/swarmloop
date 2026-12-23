import type { AppConfig } from '../../../config/env/env';
import type { ModelStepContext } from '../../agent-step';
import type { ApprovedLook } from '../../shared/screens/approved-looks';
import type { ScreenCapture } from '../../shared/screens/screen-capture';
import type { PlanVisit } from '../visit-state';
import { captureBaseline } from './baseline';
import type { DrawingRender } from './draw';
import { pagesToDraw } from './prompt-lines';

/** What a visit's drawings are made with: the renderer and the config. */
export interface DrawingDeps {
  capture: ScreenCapture;
  config: AppConfig;
}

/** The render of a plan visit, or none for a project without screens or without a worktree. One round for every picture of the visit. */
export function drawingRender(
  deps: DrawingDeps,
  ctx: ModelStepContext,
  visit: Pick<PlanVisit, 'environment' | 'mounts' | 'round'>,
): DrawingRender | null {
  const { environment, mounts, round } = visit;
  if (!environment || !mounts[0]) return null;
  return {
    capture: deps.capture,
    config: deps.config,
    key: ctx.opened.run.key,
    round,
    environment,
    tree: mounts[0].hostPath,
  };
}

/**
 * The pages the visit draws, and the page as it is now that each drawing starts from. The pages are the checked pages
 * minus those with an approved look (`looks`, of the run and of the epics above); a capture of the baseline runs only
 * when there are pages.
 */
export async function drawingOf(
  deps: DrawingDeps,
  ctx: ModelStepContext,
  visit: Pick<PlanVisit, 'environment' | 'mounts' | 'round' | 'checkPages'> & { looks: ApprovedLook[] },
): Promise<PlanVisit['drawing']> {
  const pages = pagesToDraw(visit.checkPages, visit.looks);
  const render = drawingRender(deps, ctx, visit);
  if (!render) return { pages, baseline: { paths: [], failure: null } };
  return { pages, baseline: await captureBaseline(render, pages) };
}
