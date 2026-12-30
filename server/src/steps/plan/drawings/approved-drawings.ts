import type { PlanDrawing, PlanResult } from '../../../agent-result/definitions/plan/plan';
import type { AppConfig } from '../../../config/env/env';
import type { RunImageView } from '../../../contract/documents/run-files';
import { briefFolderPath } from '../../../core/files/brief-folders';
import type { DocumentRepository } from '../../../history/documents/document.repository';
import type { AttachmentStore } from '../../../history/files/attachment-store';
import { listRunImages } from '../../../history/files/run-image-list';
import type { RunRepository } from '../../../history/runs/run.repository';
import { epicsAbove } from '../../../history/runs/subtasks/epics-above';
import { ARTIFACTS } from '../../contract/artifacts';
import { approvedLooks } from '../../shared/screens/approved-looks';
import { drawingName, drawnLookName } from '../../shared/screens/look-files';
import { imageRelativePath } from './image-path';
import { latestDrawings } from './draw';

/** What the drawn pictures of a run are read and copied with: the config, the runs above, the plan results and the attachments. */
export interface ApprovedDrawingsDeps {
  config: AppConfig;
  runs: Pick<RunRepository, 'findById'>;
  documents: DocumentRepository;
  files: Pick<AttachmentStore, 'copyImage'>;
}

type ApprovedLooks = NonNullable<PlanResult['approvedLooks']>;

/**
 * The approved looks of the drawn pictures the plan's OK approves: each render of the latest drawing of every page and
 * state is copied into the run's attachments and named as an approved look of its page. A page the person's own look
 * names, or a look of an epic above holds, gets none. `drawings` are the drawings of the visit that is done, which no
 * stored plan result holds yet. With `allowed`, only a drawing of a page on that list (the checked pages after the result's
 * changes) becomes a look, so a page taken off stays off in a later visit; without it every drawing counts.
 * Calling it again changes nothing: the copies have the same names.
 */
export async function approvedDrawings(
  deps: ApprovedDrawingsDeps,
  run: { id: number; key: string; parentRunId?: number | null },
  own: PlanResult['approvedLooks'],
  drawings: PlanDrawing[] = [],
  allowed?: readonly string[],
): Promise<ApprovedLooks> {
  const kept = await keptPages(deps, run, own ?? []);
  const images = await listRunImages(deps.config, run.key);
  const looks: ApprovedLooks = [];
  for (const drawing of await drawingsOf(deps.documents, run.id, drawings)) {
    const approved = allowed === undefined || allowed.includes(drawing.page);
    if (!kept.has(drawing.page) && approved) {
      looks.push(...(await copiedLooks(deps, run, drawing, images)));
    }
  }
  return looks;
}

/** The pages with a look of the person's own, or of an epic above: nothing is approved for them here. */
async function keptPages(
  deps: ApprovedDrawingsDeps,
  run: { id: number; parentRunId?: number | null },
  own: ApprovedLooks,
): Promise<Set<string>> {
  // The nearest epic's looks already include the looks of the epics above it.
  const [epic] = await epicsAbove(deps.runs, run);
  const epicPages = epic ? (await approvedLooks(epic, deps)).map((look) => look.page) : [];
  return new Set([...own.map((look) => look.page), ...epicPages]);
}

/** The latest drawing of each page and state, over the stored plan results of the run and the given drawings, oldest first. */
async function drawingsOf(
  documents: DocumentRepository,
  runId: number,
  drawings: PlanDrawing[],
): Promise<PlanDrawing[]> {
  const bodies = await documents.bodiesOfKind(runId, ARTIFACTS.planResult.kind);
  const stored = bodies.flatMap((body) => ARTIFACTS.planResult.parse(body).drawings ?? []);
  return latestDrawings([...stored, ...drawings]);
}

/** The renders of a drawing in the newest round that holds any of them. A page's renders and a state's never match each other. */
function rendersOf(images: RunImageView[], name: string): RunImageView[] {
  const renders = images.filter((image) => image.kind === 'drawing' && image.step === 'plan' && image.screen === name);
  const newest = renders.map((image) => Number(image.round)).sort((a, b) => b - a)[0];
  return renders.filter((image) => Number(image.round) === newest);
}

/** Copies each render of a drawing into the run's attachments and returns the approved look each copy is. */
async function copiedLooks(
  deps: ApprovedDrawingsDeps,
  run: { key: string },
  drawing: PlanDrawing,
  images: RunImageView[],
): Promise<ApprovedLooks> {
  const name = drawingName(drawing.page, drawing.state);
  const looks: ApprovedLooks = [];
  for (const render of rendersOf(images, name)) {
    const copy = drawnLookName({ name, width: render.width, height: render.height, scheme: render.scheme });
    await deps.files.copyImage(run.key, imageRelativePath(run.key, render), run.key, copy);
    looks.push({
      page: drawing.page,
      ...(drawing.state !== undefined ? { state: drawing.state } : {}),
      picture: `${briefFolderPath('attachments')}/${copy}`,
      scheme: render.scheme,
      width: render.width,
      height: render.height,
    });
  }
  return looks;
}
