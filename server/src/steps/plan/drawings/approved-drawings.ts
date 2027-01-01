import type { PlanDrawing, PlanResult } from '../../../agent-result/definitions/plan/plan';
import type { AppConfig } from '../../../config/env/env';
import type { RunImageView } from '../../../contract/documents/run-files';
import { briefFolderPath } from '../../../core/files/brief-folders';
import type { DocumentRepository } from '../../../history/documents/document.repository';
import type { AttachmentStore } from '../../../history/files/attachment-store';
import { listRunImages } from '../../../history/files/run-image-list';
import { ARTIFACTS } from '../../contract/artifacts';
import type { ApprovedLook } from '../../shared/screens/approved-looks';
import { drawingName, drawnLookName } from '../../shared/screens/look-files';
import { imageRelativePath } from './image-path';
import { latestDrawings, type DrawnPicture } from './draw';

/** What the approved drawings are copied with: the config for the images and the attachments. */
export interface ApprovedDrawingsDeps {
  config: AppConfig;
  files: Pick<AttachmentStore, 'copyImage'>;
}

type ApprovedLooks = NonNullable<PlanResult['approvedLooks']>;

/** What the choice of drawings reads from the database: the drawings of the stored plan results and the pages an epic above holds a look of. */
export interface DrawingRecord {
  stored: PlanDrawing[];
  epicPages: string[];
}

/**
 * Reads the drawings of the run's stored plan results. The epic pages are those of `looks`, the looks of the run's chain
 * the visit already read: the ones an epic above holds, not the run itself.
 */
export async function readDrawingRecord(
  deps: { documents: Pick<DocumentRepository, 'bodiesOfKind'> },
  run: { id: number; key: string },
  looks: ApprovedLook[],
): Promise<DrawingRecord> {
  const bodies = await deps.documents.bodiesOfKind(run.id, ARTIFACTS.planResult.kind);
  const stored = bodies.flatMap((body) => ARTIFACTS.planResult.parse(body).drawings ?? []);
  const epicPages = looks.filter((look) => look.owner !== run.key).map((look) => look.page);
  return { stored, epicPages };
}

/**
 * The drawings the plan's OK approves, each with its newest renders: the latest drawing of every page and state over the
 * stored results and the given `drawings` (those of the visit, which no stored result holds yet), minus the pages the
 * person's own look (`own`) or an epic above holds. With `allowed`, only a drawing of a page on that list (the checked
 * pages after the result's changes) counts; without it every drawing does. A drawing with no render is left out.
 */
export function approvableDrawings(
  record: DrawingRecord,
  images: RunImageView[],
  own: PlanResult['approvedLooks'],
  drawings: PlanDrawing[] = [],
  allowed?: readonly string[],
): DrawnPicture[] {
  const kept = new Set([...(own ?? []).map((look) => look.page), ...record.epicPages]);
  return latestDrawings([...record.stored, ...drawings])
    .filter((drawing) => !kept.has(drawing.page) && (allowed === undefined || allowed.includes(drawing.page)))
    .map((drawing) => ({ drawing, images: rendersOf(images, drawingName(drawing.page, drawing.state)) }))
    .filter((picture) => picture.images.length > 0);
}

/**
 * The approved looks of the drawn pictures the plan's OK approves (`approvableDrawings`): each render of each is copied
 * into the run's attachments and named as an approved look of its page. The `record` is the one the visit read.
 * Calling it again changes nothing: the copies have the same names.
 */
export async function approvedDrawings(
  deps: ApprovedDrawingsDeps,
  run: { key: string },
  record: DrawingRecord,
  own: PlanResult['approvedLooks'],
  drawings: PlanDrawing[] = [],
  allowed?: readonly string[],
): Promise<ApprovedLooks> {
  const images = await listRunImages(deps.config, run.key);
  const chosen = approvableDrawings(record, images, own, drawings, allowed);
  const looks: ApprovedLooks = [];
  for (const { drawing, images: renders } of chosen) looks.push(...(await copiedLooks(deps, run, drawing, renders)));
  return looks;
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
  renders: RunImageView[],
): Promise<ApprovedLooks> {
  const name = drawingName(drawing.page, drawing.state);
  const looks: ApprovedLooks = [];
  for (const render of renders) {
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
