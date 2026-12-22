import { stat } from 'fs/promises';
import { join } from 'path';
import type { PlanResult } from '../../../agent-result/definitions/plan/plan';
import type { AppConfig } from '../../../config/env/env';
import type { ColorScheme } from '../../../contract/documents/run-files';
import { briefFolderPath, epicFolderPath } from '../../../core/files/brief-folders';
import type { DocumentRepository } from '../../../history/documents/document.repository';
import { attachmentsDir } from '../../../history/files/run-paths';
import type { RunRepository } from '../../../history/runs/run.repository';
import { epicsAbove } from '../../../history/runs/subtasks/epics-above';
import { ARTIFACTS } from '../../contract/artifacts';

/**
 * A picture the person gave, or the plan drew and got approved, as the approved look of a page: the page, the colour
 * scheme it shows, the run that holds the file in its attachments and its name. A state look names its state, and a
 * drawn picture carries the width and height it shows; a person's picture carries neither.
 */
export interface ApprovedLook {
  page: string;
  scheme: ColorScheme;
  owner: string;
  name: string;
  state?: string;
  width?: number;
  height?: number;
}

/** The optional fields a plan names for a look, as the plan result holds them. */
type LookFields = Pick<ApprovedLook, 'state' | 'width' | 'height'>;

/** The optional fields of a look that are set, and no others: a person's picture gets no key for a size it does not have. */
function carriedFields(entry: LookFields): LookFields {
  return {
    ...(entry.state !== undefined ? { state: entry.state } : {}),
    ...(entry.width !== undefined && entry.height !== undefined ? { width: entry.width, height: entry.height } : {}),
  };
}

interface ResolveDeps {
  config: AppConfig;
  runs: Pick<RunRepository, 'findById'>;
}

/** What names a picture: the run that holds it and the file. */
type Picture = Pick<ApprovedLook, 'owner' | 'name'>;

/** One path segment: a file name that cannot leave its folder. */
function isName(name: string): boolean {
  return name !== '' && name !== '.' && name !== '..' && !name.includes('/');
}

/** The owner and name a picture path names, as the run `chain[0]` sees it, with the epics above it after it; null when the path names no such place. */
function named(path: string, chain: { key: string }[]): Picture | null {
  const places = chain.map(({ key }, index) => ({
    owner: key,
    folder: index === 0 ? briefFolderPath('attachments') : epicFolderPath(key, 'attachments'),
  }));
  for (const { owner, folder } of places) {
    const name = path.startsWith(`${folder}/`) ? path.slice(folder.length + 1) : '';
    if (isName(name)) return { owner, name };
  }
  return null;
}

/** The picture a path names, as the run `chain[0]` sees it, when it is a file attached to that run or to an epic above it; the images folder never counts. */
async function resolved(config: AppConfig, path: string, chain: { key: string }[]): Promise<Picture | null> {
  const picture = named(path, chain);
  if (!picture) return null;
  const file = await stat(join(attachmentsDir(config, picture.owner), picture.name)).catch(() => null);
  return file?.isFile() ? picture : null;
}

/** The picture a path names for the run, as `resolved` says; null for a path that is no attachment of the run or of an epic above it. */
export async function resolvePicture(
  deps: ResolveDeps,
  run: { key: string; parentRunId?: number | null },
  path: string,
): Promise<Picture | null> {
  return resolved(deps.config, path, [run, ...(await epicsAbove(deps.runs, run))]);
}

/** The looks a run's plan names: the result being checked when `own` is given for the run itself, else its latest stored plan result. */
async function namedLooks(
  documents: DocumentRepository,
  key: string,
  own: PlanResult['approvedLooks'],
): Promise<NonNullable<PlanResult['approvedLooks']>> {
  if (own) return own;
  const body = await documents.latestBody(key, ARTIFACTS.planResult.kind);
  return (body ? ARTIFACTS.planResult.parse(body).approvedLooks : undefined) ?? [];
}

/**
 * The approved looks that apply to the run: those its plan names (`own`, the result being checked, in place of its
 * stored one) and those of each run above it, each resolved against the run that named it. A page keeps every picture
 * given for it, the whole page and its pieces, the nearest run's first and each file once; a picture that resolves to
 * no file is dropped. A look that names no scheme, as in an older plan, shows the light scheme.
 */
export async function approvedLooks(
  run: { key: string; parentRunId?: number | null },
  deps: ResolveDeps & { documents: DocumentRepository },
  own?: PlanResult['approvedLooks'],
): Promise<ApprovedLook[]> {
  const chain = [run, ...(await epicsAbove(deps.runs, run))];
  const looks = new Map<string, ApprovedLook>();
  for (const [index, namer] of chain.entries()) {
    for (const entry of await namedLooks(deps.documents, namer.key, index === 0 ? own : undefined)) {
      const resolvedPicture = await resolved(deps.config, entry.picture, chain.slice(index));
      if (resolvedPicture)
        looks.set(`${entry.page}\n${resolvedPicture.owner}\n${resolvedPicture.name}`, {
          page: entry.page,
          scheme: entry.scheme ?? 'light',
          ...resolvedPicture,
          ...carriedFields(entry),
        });
    }
  }
  return [...looks.values()];
}

/** The pages with an approved picture of the run or of a run above it: their committed HTML may be removed. */
export async function picturedPages(
  run: { key: string; parentRunId?: number | null },
  deps: ResolveDeps & { documents: DocumentRepository },
): Promise<string[]> {
  return (await approvedLooks(run, deps)).map((look) => look.page);
}

/** The path of the look's picture as the viewer sees it: its own attachments, or those of the epic that holds it. */
export function lookPicturePath(viewer: { key: string }, look: Picture): string {
  return look.owner === viewer.key
    ? `${briefFolderPath('attachments')}/${look.name}`
    : `${epicFolderPath(look.owner, 'attachments')}/${look.name}`;
}

/** The checked pages with the page of every look added, in order, each once. */
export function withLookPages(pages: readonly string[], looks: readonly ApprovedLook[]): string[] {
  return [...new Set([...pages, ...looks.map((look) => look.page)])];
}
