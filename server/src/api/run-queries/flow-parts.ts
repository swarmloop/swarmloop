import type { FlowView } from '../../contract/api';
import { readPlanChat, askedPictures } from '../../contract/backlog/plan-chat';
import type { RunFilesView } from '../../contract/documents/run-files';
import { STORED_REVIEWERS } from '../../contract/steps/steps';
import { SUBTASKS_KIND } from '../../contract/steps/subtask';
import { reviewKinds } from '../../agent-result/stored-review';
import type { DocumentRepository } from '../../history/documents/document.repository';
import type { DocumentEntity, FlowEntity } from '../../history/entities';
import type { ListedRun, RunRow } from '../../history/runs/reads/listed-runs';
import { isSpendOnly, type LiveChange } from '../../live/change';
import { renderProjects, storedProjects } from '../../config/agents/checkout-path';
import { parsePaths } from '../../git/commit-paths';
import { PARKED_CONFLICT_KINDS } from '../../pipeline/commands/parked-conflict';
import { ARTIFACTS } from '../../steps/contract/artifacts';
import { OPEN_ITEM_KINDS } from '../../steps/shared/questions/open-items';
import { deliveryEntriesOf, deliveryViews } from '../run-view/delivery';
import { latest } from '../run-view/flow/flow';
import { TASK_LINE_DOCUMENT_KINDS } from '../run-view/flow/task-runs';
import { mergeRequestViews } from '../run-view/merge-requests';
import { launchView } from '../run-view/visits/live';

/** The top-level parts of the run page, each rebuilt from its own sources. */
export const FLOW_PARTS = [
  'identity',
  'delivery',
  'brief',
  'tasks',
  'state',
  'metrics',
  'phases',
  'launches',
  'files',
] as const;

export type FlowPartName = (typeof FLOW_PARTS)[number];

/** What a part of the run page is built from. A change that touches none of it leaves the part as it is. */
export interface PartSources {
  /** The keys of the page the part builds. A key the part leaves out is absent from the page. */
  keys: ReadonlyArray<keyof FlowView>;
  /** The run columns whose write moves the part; `any` for every column. */
  columns: readonly string[] | 'any';
  /** The kinds of which the part reads the latest document. */
  latest: readonly string[];
  /** The kinds of which the part reads every document: a visit's own documents, later instructions. */
  every: readonly string[];
  /** The prefix of kinds of which the part reads every document. */
  prefixes: readonly string[];
  /** The part shows the open items and the state of the run, which read the kinds of `STATE_KINDS`. */
  state: boolean;
  visits: boolean;
  loops: boolean;
  statuses: boolean;
  checks: boolean;
  agents: boolean;
  label: boolean;
}

/** The kinds the open items, the held questions and the parked conflict of a run are read from. */
export const STATE_KINDS: readonly string[] = [...OPEN_ITEM_KINDS, ...PARKED_CONFLICT_KINDS];

/** The documents of a visit that a phase chip, a return note and the reason of a stopped step read, whichever visit owns them. */
const VISIT_KINDS: readonly string[] = [
  ARTIFACTS.issues.kind,
  ARTIFACTS.handoff.kind,
  'review_report',
  'review_residual',
  'pipeline_log',
  'error',
  ...STORED_REVIEWERS.flatMap(reviewKinds),
];

/** The kinds that tell when a question was asked. */
export const ASKING_KINDS = ['questions', 'subtask_questions', 'review_questions', 'pending'];

export const NO_SOURCES: PartSources = {
  keys: [],
  columns: [],
  latest: [],
  every: [],
  prefixes: [],
  state: false,
  visits: false,
  loops: false,
  statuses: false,
  checks: false,
  agents: false,
  label: false,
};

export const PART_SOURCES: Record<FlowPartName, PartSources> = {
  identity: {
    ...NO_SOURCES,
    keys: [
      'key',
      'name',
      'title',
      'status',
      'currentStep',
      'updatedAt',
      'stepStartedAt',
      'parentKey',
      'mergeWait',
      'backlog',
      'epicBacklog',
      'dependsOn',
      'neededBy',
      'startedBy',
      'mainAtStart',
      'ownerSince',
      'lastPassFailure',
      'workspace',
    ],
    columns: 'any',
    latest: ['requirements'],
    label: true,
  },
  delivery: {
    ...NO_SOURCES,
    keys: ['mergeRequests', 'delivery'],
    columns: ['mergeOutcome'],
    latest: [ARTIFACTS.mergeRequest.kind, ARTIFACTS.delivery.kind, ARTIFACTS.repos.kind],
  },
  brief: {
    ...NO_SOURCES,
    keys: ['brief'],
    columns: ['state', 'stateReason', 'status', 'currentStep', 'mergeOutcome'],
    state: true,
  },
  tasks: {
    ...NO_SOURCES,
    keys: ['tasks', 'taskLine', 'mergeQueue', 'planRevision', 'eta', 'epic'],
    columns: 'any',
    latest: ['requirements', SUBTASKS_KIND, ARTIFACTS.planChat.kind],
    state: true,
    visits: true,
    agents: true,
  },
  state: {
    ...NO_SOURCES,
    keys: [
      'resume',
      'state',
      'stateReason',
      'outcome',
      'merge',
      'actions',
      'revision',
      'items',
      'sentence',
      'reason',
      'failure',
    ],
    columns: 'any',
    latest: ['loop_mark', 'spend', SUBTASKS_KIND, 'ci_skip'],
    every: ['error', 'review_residual', 'pipeline_log'],
    state: true,
    visits: true,
  },
  metrics: { ...NO_SOURCES, keys: ['metrics'], columns: 'any', visits: true, agents: true },
  phases: {
    ...NO_SOURCES,
    keys: ['phases', 'returns', 'relaunches', 'checkCommands'],
    columns: 'any',
    every: VISIT_KINDS,
    visits: true,
    loops: true,
    statuses: true,
    checks: true,
    agents: true,
  },
  launches: {
    ...NO_SOURCES,
    keys: ['launches', 'projects', 'paths'],
    columns: ['projects', 'currentStep', 'workspace'],
    latest: [ARTIFACTS.commit.kind, ARTIFACTS.pendingRepos.kind],
    visits: true,
    agents: true,
  },
  files: {
    ...NO_SOURCES,
    keys: ['files'],
    columns: 'any',
    latest: [ARTIFACTS.planChat.kind],
    visits: true,
    checks: true,
    agents: true,
  },
};

function kindsOf(part: PartSources): { latest: string[]; every: string[] } {
  return {
    latest: [...part.latest, ...(part.state ? STATE_KINDS : [])],
    every: [...part.every],
  };
}

/** The page keys that show what a run spent: its figures, and the epic total that sums them. */
const SPEND_KEYS: ReadonlyArray<keyof FlowView> = ['metrics', 'epic'];

/** True when a change of the run moves what the part is built from. */
export function touches(part: PartSources, change: LiveChange): boolean {
  switch (change.kind) {
    case 'run':
      // A write of the cost alone, as an in-flight spend makes, moves only the keys that show the spend.
      if (isSpendOnly(change)) {
        return part.keys.some((key) => SPEND_KEYS.includes(key));
      }
      return part.columns === 'any' || change.columns.some((column) => part.columns.includes(column));
    case 'document': {
      const { latest, every } = kindsOf(part);
      return (
        latest.includes(change.document) ||
        every.includes(change.document) ||
        part.prefixes.some((prefix) => change.document.startsWith(prefix))
      );
    }
    case 'visit':
      return part.visits;
    case 'loop':
      return part.loops;
    case 'status':
      return part.statuses;
    case 'check':
      return part.checks;
    case 'agent':
      return part.agents;
    case 'label':
      return part.label;
    case 'removed':
      return true;
  }
}

/** The parts of the page that a batch of changes of one run moves. */
export function partsTouched(changes: readonly LiveChange[]): Set<FlowPartName> {
  const touched = new Set<FlowPartName>();
  for (const name of FLOW_PARTS) {
    if (changes.some((change) => touches(PART_SOURCES[name], change))) {
      touched.add(name);
    }
  }
  return touched;
}

/** The kinds of document to read for what a set of parts is built from, and the prefixes of the kinds of which to read every document. */
export function documentKinds(chosen: readonly PartSources[]): {
  latest: string[];
  every: string[];
  prefixes: string[];
} {
  const every = new Set(chosen.flatMap((part) => kindsOf(part).every));
  const latest = new Set(chosen.flatMap((part) => kindsOf(part).latest));
  return {
    latest: [...latest].filter((kind) => !every.has(kind)),
    every: [...every],
    prefixes: [...new Set(chosen.flatMap((part) => part.prefixes))],
  };
}

/** The documents of a page, and for a split run the documents its subtasks' lines show, read together. */
interface PageDocuments {
  own: DocumentEntity[];
  ofChildren: DocumentEntity[];
}

/**
 * The documents a view needs: the latest of some kinds, every one of others, oldest first. For the subtasks' runs
 * `children`, the latest documents of the kinds a task line shows come in the same read, apart in `ofChildren`.
 */
export async function pageDocumentsOf(
  sources: { documents: Pick<DocumentRepository, 'latestDocuments' | 'documentsOfKinds'> },
  run: Pick<RunRow, 'id'>,
  built: readonly PartSources[],
  children: readonly Pick<RunRow, 'id'>[] = [],
): Promise<PageDocuments> {
  const kinds = documentKinds(built);
  const lineKinds = children.length > 0 ? TASK_LINE_DOCUMENT_KINDS : [];
  const latestOnes = await sources.documents.latestDocuments(
    [run.id, ...children.map(({ id }) => id)],
    [...new Set([...kinds.latest, ...lineKinds])],
  );
  const everyOnes = await sources.documents.documentsOfKinds(run.id, kinds.every, kinds.prefixes);
  const own = latestOnes.filter(({ runId, kind }) => runId === run.id && kinds.latest.includes(kind));
  return {
    own: [...own, ...everyOnes].sort((left, right) => left.id - right.id),
    ofChildren: latestOnes.filter(({ runId, kind }) => runId !== run.id && lineKinds.includes(kind)),
  };
}

/** The documents a view of one run needs: the latest of some kinds, every one of others, oldest first. */
export async function documentsOf(
  sources: { documents: Pick<DocumentRepository, 'latestDocuments' | 'documentsOfKinds'> },
  run: Pick<RunRow, 'id'>,
  built: readonly PartSources[],
): Promise<DocumentEntity[]> {
  return (await pageDocumentsOf(sources, run, built)).own;
}

/** What the builders of these parts read of one page build. */
interface PartReads {
  run: ListedRun;
  documents: DocumentEntity[];
  launches(): Promise<FlowEntity[]>;
  sources: { runFiles: { filesOf(key: string): Promise<RunFilesView> } };
}

/** The merge requests and the delivery of the run. */
export function delivery({ run, documents }: PartReads): Partial<FlowView> {
  const entries = deliveryEntriesOf(
    latest(documents, ARTIFACTS.delivery.kind),
    latest(documents, ARTIFACTS.repos.kind),
  );
  return {
    mergeRequests: mergeRequestViews(run.mergeOutcome, latest(documents, ARTIFACTS.mergeRequest.kind), entries),
    delivery: deliveryViews(latest(documents, ARTIFACTS.delivery.kind)),
  };
}

/** The launches of the run, its projects and the paths its commit stages. */
export async function launches(reads: PartReads): Promise<Partial<FlowView>> {
  const { run, documents } = reads;
  return {
    launches: (await reads.launches()).map(launchView),
    projects: storedProjects(
      renderProjects([...storedProjects(run.projects), ...storedProjects(latest(documents, 'pending_repos'))]),
    ),
    paths: run.currentStep === 'commit' ? parsePaths(latest(documents, 'commit') ?? '') : [],
  };
}

/** The pictures, attachments and check files of the run, less the pictures an ask of the plan chat showed. */
export async function files({ run, documents, sources }: PartReads): Promise<Partial<FlowView>> {
  const view = await sources.runFiles.filesOf(run.key);
  const asked = new Set(
    askedPictures(readPlanChat(latest(documents, ARTIFACTS.planChat.kind)))
      .flat()
      .map(({ path }) => path),
  );
  return { files: { ...view, images: view.images.filter(({ path }) => !asked.has(path)) } };
}
