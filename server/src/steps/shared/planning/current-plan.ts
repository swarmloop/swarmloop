import type { PlanFields } from '../../../integrations/requirements-source/requirements-record';
import type { DocumentRepository } from '../../../history/documents/document.repository';
import type { GitChange } from '../../../agent-result/definitions/implementation/git-change';
import type { ApartPlace, SplitFields } from '../../../agent-result/definitions/plan/split-fields';
import { ARTIFACTS } from '../../contract/artifacts';
import { planItemsFromTasks } from '../../plan/tasks';
import { planFields, readPlan } from '../../plan/record';
import { itemFiles } from './answer-checks/item-files';

/** The plan of a run: its fields, and the second places its newest plan keeps apart (only when some). */
type CurrentPlan = PlanFields & { apart?: ApartPlace[] };

/** The checklist a plan or plan-improve result holds, and the places it keeps apart. The checklist is empty when the result keeps the plan before it. */
function planResultOf(
  artifact: typeof ARTIFACTS.planImproveResult | typeof ARTIFACTS.planResult,
  body: string,
): { items: string[]; apart: ApartPlace[] } {
  const result: Pick<SplitFields, 'tasks'> & { plan: string[]; apart?: ApartPlace[] } = artifact.parse(body);
  return {
    items: result.plan.length > 0 ? result.plan : planItemsFromTasks(result.tasks),
    apart: result.apart ?? [],
  };
}

/** The corrected checklist an implement result holds; empty when it sent none. */
function implementResultItems(
  artifact: typeof ARTIFACTS.implementationResult | typeof ARTIFACTS.implementationImproveResult,
  body: string,
): string[] {
  return artifact.parse(body).plan ?? [];
}

/** The kinds the plan of a run is read from, in the order `currentPlan` reads them. */
export const PLAN_KINDS: string[] = [
  ARTIFACTS.requirements.kind,
  ARTIFACTS.planImproveResult.kind,
  ARTIFACTS.planResult.kind,
  ARTIFACTS.implementationResult.kind,
  ARTIFACTS.implementationImproveResult.kind,
];

/** True when the run holds a plan, from the bodies of `PLAN_KINDS` that were read: `currentPlan` is not null on the same condition. */
export function holdsPlan(bodyOf: (kind: string) => string | null): boolean {
  if (readPlan(bodyOf(ARTIFACTS.requirements.kind)) !== null) return true;
  const holds = (kind: string, itemsOfBody: (body: string) => string[]) => {
    const body = bodyOf(kind);
    return body !== null && itemsOfBody(body).length > 0;
  };
  return (
    holds(ARTIFACTS.planImproveResult.kind, (body) => planResultOf(ARTIFACTS.planImproveResult, body).items) ||
    holds(ARTIFACTS.planResult.kind, (body) => planResultOf(ARTIFACTS.planResult, body).items) ||
    holds(ARTIFACTS.implementationResult.kind, (body) => implementResultItems(ARTIFACTS.implementationResult, body)) ||
    holds(ARTIFACTS.implementationImproveResult.kind, (body) =>
      implementResultItems(ARTIFACTS.implementationImproveResult, body),
    )
  );
}

/**
 * The plan of a run: the checklist of the newest plan, plan-improve or implement result that holds one, and the name, overview and
 * decision of the plan in the requirements record. The places the newest plan or plan-improve result keeps apart come with it, when it
 * has any, even when an implement result corrected the checklist later. A run without results reads the plan in the requirements record.
 */
export async function currentPlan(documents: DocumentRepository, key: string): Promise<CurrentPlan | null> {
  const stored = readPlan(await documents.latestBody(key, ARTIFACTS.requirements.kind));
  const planned = (await plannedResults(documents, key)).sort((a, b) => b.id - a.id);
  const corrected = await correctedByImplement(documents, key);
  const items = [...planned, ...corrected].sort((a, b) => b.id - a.id).find((result) => result.items.length > 0)?.items;
  if (!items) return stored;
  const apart = planned.find((result) => result.items.length > 0)?.apart ?? [];
  return { ...(stored ?? planFields([])), items, ...(apart.length > 0 ? { apart } : {}) };
}

/** The plan and plan-improve results of a run, each with its checklist and the places it keeps apart. */
async function plannedResults(
  documents: DocumentRepository,
  key: string,
): Promise<{ id: number; items: string[]; apart: ApartPlace[] }[]> {
  return [
    {
      doc: await documents.latestDocument(key, ARTIFACTS.planImproveResult.kind),
      artifact: ARTIFACTS.planImproveResult,
    },
    { doc: await documents.latestDocument(key, ARTIFACTS.planResult.kind), artifact: ARTIFACTS.planResult },
  ].flatMap(({ doc, artifact }) => (doc ? [{ id: doc.id, ...planResultOf(artifact, doc.body) }] : []));
}

/** The change of the newest plan or plan-improve result that gives one: what the run's names come from. Undefined when none does. */
export async function currentChange(documents: DocumentRepository, key: string): Promise<GitChange | undefined> {
  const found = [
    {
      doc: await documents.latestDocument(key, ARTIFACTS.planImproveResult.kind),
      artifact: ARTIFACTS.planImproveResult,
    },
    { doc: await documents.latestDocument(key, ARTIFACTS.planResult.kind), artifact: ARTIFACTS.planResult },
  ].flatMap(({ doc, artifact }) => {
    const change = doc ? artifact.parse(doc.body).change : undefined;
    return doc && change ? [{ id: doc.id, change }] : [];
  });
  return found.sort((a, b) => b.id - a.id)[0]?.change;
}

/** The files the items of the run's plan name; none without a plan. */
export async function plannedFiles(documents: DocumentRepository, key: string): Promise<string[]> {
  return ((await currentPlan(documents, key))?.items ?? []).flatMap(itemFiles);
}

/** The corrected checklists the implement steps sent, newest first with the others; a result without one is skipped. */
async function correctedByImplement(
  documents: DocumentRepository,
  key: string,
): Promise<{ id: number; items: string[] }[]> {
  const found = [
    {
      doc: await documents.latestDocument(key, ARTIFACTS.implementationResult.kind),
      artifact: ARTIFACTS.implementationResult,
    },
    {
      doc: await documents.latestDocument(key, ARTIFACTS.implementationImproveResult.kind),
      artifact: ARTIFACTS.implementationImproveResult,
    },
  ];
  return found.flatMap(({ doc, artifact }) =>
    doc ? [{ id: doc.id, items: implementResultItems(artifact, doc.body) }] : [],
  );
}
