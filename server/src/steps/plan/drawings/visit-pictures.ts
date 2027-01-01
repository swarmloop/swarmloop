import type { StepResult } from '../../contract/step-contract';
import type { AppConfig } from '../../../config/env/env';
import type { ModelStepContext } from '../../agent-step';
import type { SubtaskOps } from '../../shared/subtasks/subtask-ops';
import type { ApprovedLook } from '../../shared/screens/approved-looks';
import type { ScreenCapture } from '../../shared/screens/screen-capture';
import { ARTIFACTS } from '../../contract/artifacts';
import { imagesDir } from '../../../history/files/run-paths';
import type { ResearchResult } from '../../../agent-result/definitions/plan/research';
import type { PlanLaunch, PlanReads, PlanVisit } from '../visit-state';
import { pagesAfter } from '../../shared/screens/page-write';
import { listRunImages } from '../../../history/files/run-image-list';
import { askApproval } from './approval';
import { approvableDrawings } from './approved-drawings';
import type { RunImageView } from '../../../contract/documents/run-files';
import type { PlanResult } from '../../../agent-result/definitions/plan/plan';
import { drawingsToAsk, lastAskedDrawings } from './asked-pictures';
import { captureBaseline } from './baseline';
import type { DrawingRender, DrawnPicture } from './draw';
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
  visit: Pick<PlanVisit, 'environment' | 'version' | 'mounts' | 'round'>,
): DrawingRender | null {
  const { environment, version, mounts, round } = visit;
  if (!environment || !mounts[0]) return null;
  return {
    capture: deps.capture,
    config: deps.config,
    key: ctx.opened.run.key,
    round,
    environment,
    version,
    tree: mounts[0].hostPath,
  };
}

/**
 * The pages the visit draws, and the page as it is now that each drawing starts from. The pages are the checked pages
 * minus those with an approved look (`looks`, of the run and of the epics above); a capture of the baseline runs only
 * when there are pages. `named` are the answers the brief names as right, which the baseline's capture passes on.
 */
export async function drawingOf(
  deps: DrawingDeps,
  ctx: ModelStepContext,
  visit: Pick<PlanVisit, 'environment' | 'version' | 'mounts' | 'round' | 'checkPages'> & {
    looks: ApprovedLook[];
    named?: ResearchResult['checkAnswers'];
  },
): Promise<PlanVisit['drawing']> {
  const pages = pagesToDraw(visit.checkPages, visit.looks);
  const render = drawingRender(deps, ctx, visit);
  if (!render) return { pages, baseline: { paths: [], failure: null } };
  return { pages, baseline: await captureBaseline({ ...render, named: visit.named }, pages) };
}

/** Who approves the plan's pictures: a person or a planner; none when the agent decides or the project has no design approval. */
export function approverOf(environment: PlanVisit['environment']): 'person' | 'planner' | null {
  const approval = environment?.design?.approval;
  return approval === 'person' || approval === 'planner' ? approval : null;
}

/** The drawings the plan's OK would approve for a result, each with its newest renders: the one gather the ask and its check share. */
export async function approvableOf(
  visit: Pick<PlanVisit, 'drawingRecord' | 'pages'>,
  images: RunImageView[],
  result: Pick<PlanResult, 'approvedLooks' | 'drawings'>,
): Promise<DrawnPicture[]> {
  return approvableDrawings(
    await visit.drawingRecord(),
    images,
    result.approvedLooks,
    result.drawings,
    pagesAfter(visit.pages, result),
  );
}

/**
 * The OK of the pictures the plan drew and of every drawing no ask has shown, asked through the one question path. A question that waits for the person
 * leaves the run waiting on it. The planner's own answer is recorded as the person's would be, and the visit repeats,
 * so the agent keeps a picture on an OK and redraws it on asked changes. The drawn result is stored with the ask, so
 * the run's record holds the renders and a later visit reads the drawings from it.
 */
export async function pictureApproval(
  deps: { subtasks: SubtaskOps | undefined; config: AppConfig },
  ctx: ModelStepContext,
  visit: PlanVisit,
  launch: PlanLaunch,
  reads: PlanReads,
): Promise<StepResult | null> {
  const approval = approverOf(visit.environment);
  const { run, startedAt } = ctx.opened;
  if (!deps.subtasks || !approval) return null;
  const images = await listRunImages(deps.config, run.key);
  const approvable = await approvableOf(visit, images, launch.result);
  const log = await reads.chat();
  // An ask again shows what this visit redrew, or else what the last ask showed.
  const again = launch.result.askPictures?.trim();
  const redrawn = launch.drawn();
  const base = again && redrawn.length === 0 ? lastAskedDrawings(approvable, images, log) : redrawn;
  const drawn = drawingsToAsk(base, approvable, log);
  if (drawn.length === 0) return null;
  // Every question left from an earlier visit is answered by now, so a new ask is the only open one.
  if (reads.questions.trim()) await ctx.write(ARTIFACTS.questions, '');
  const ask = {
    run,
    approval,
    ops: deps.subtasks,
    imagesRoot: imagesDir(deps.config, run.key),
    images,
    ...(again ? { again: { explanation: again, ask: startedAt } } : {}),
  };
  const asked = await askApproval(ask, drawn);
  const outputs: StepResult['outputs'] = [{ artifact: ARTIFACTS.planResult, value: launch.result }];
  if (asked.kind === 'waiting') {
    return {
      route: { to: 'wait', reason: 'questions are open' },
      summary: `${startedAt} the pictures wait for an OK`,
      outputs,
    };
  }
  return {
    route: { to: 'jump', step: 'plan' },
    summary: `${startedAt} the planner answered the pictures`,
    outputs,
  };
}
