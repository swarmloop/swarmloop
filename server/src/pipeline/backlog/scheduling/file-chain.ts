import { settled, type Subtask } from '../../../contract/steps/subtask';
import type { BacklogTaskRecord } from '../../../history/backlog/backlog.repository';
import { decisionLine, sharedFileEdges, type SharedFileEdge } from '../../../steps/plan/tasks';
import type { DocsLists, TaskFiles } from '../../../steps/shared/subtasks/file-overlap';
import type { BacklogWriters, MilestoneRecord } from '../../../history/backlog/writers';
import { holdOrRefuse } from '../actions/task-claim';
import { milestoneStartOrder } from './rules';
import { isStarted } from './task-rules';
import { mayStart } from './task-readiness';

/** The backlog's tasks with the chain edges the shared files make, the tasks whose chain edges changed and one decision line per new edge. */
export interface ChainedBacklog {
  tasks: BacklogTaskRecord[];
  /** The tasks as they were given to the chain, before it remade any. */
  read: BacklogTaskRecord[];
  /** The slugs of the tasks that gained or lost a chain edge. */
  touched: string[];
  /** The epic's own line for each new edge: `<later> depends on <earlier>: both change <file>`. */
  decisions: string[];
}

/** A started task whose run failed or stopped: it cannot move by itself, so no task waits for it. */
function cannotMove(record: BacklogTaskRecord): boolean {
  return isStarted(record) && (record.runState === 'failed' || record.runState === 'stopped');
}

/** The chain edges a record holds now: the slugs it lists among its depends that the chain made. */
function chainEdges(record: BacklogTaskRecord): string[] {
  return (record.chained ?? []).filter((slug) => record.depends.includes(slug));
}

/** A task that fixes main goes first, as a started task does: it starts on its red main and waits for no task through shared files. */
function fixesMain(record: BacklogTaskRecord): boolean {
  return record.fixesMain !== null;
}

/**
 * The record as the chain reads it: a task that has not started, or that fixes main, loses its chain edges, which the
 * chain makes again. Its repositories go with its files, so the chain compares each file with its repository.
 */
function copyOf(record: BacklogTaskRecord, slugs: ReadonlySet<string>): Subtask & TaskFiles {
  const held = isStarted(record) && !fixesMain(record) ? [] : chainEdges(record);
  return {
    id: record.slug,
    title: record.title,
    description: record.description,
    depends: record.depends.filter((id) => slugs.has(id) && !held.includes(id)),
    files: record.files,
    repositories: record.repositories,
    proof: '',
    status: 'pending',
  };
}

/** The record with the chain edges the chain made now in place of the ones it held: what a person or a planner wrote stays. */
function remade(record: BacklogTaskRecord, edges: SharedFileEdge[]): BacklogTaskRecord {
  const made = edges.filter((edge) => edge.later === record.slug).map((edge) => edge.earlier);
  const old = chainEdges(record);
  if (made.length === old.length && made.every((slug) => old.includes(slug))) return record;
  return { ...record, depends: [...record.depends.filter((slug) => !old.includes(slug)), ...made], chained: made };
}

/**
 * Chains every task of the backlog that is not settled by the epic's `sharedFileEdges`: a started task whose run is
 * working or waiting counts as earlier than every task that has not started, as does a task that fixes main, which
 * gains no chain edge, so it starts on its red main beside the started tasks it shares files with; the others go in plan order: by the order their milestones start in
 * (the active one, the chain queued behind it, the rest by number; an item with no milestone last), then by position.
 * A task that may start now (the owner asked to run it, or its milestone is active) ranks first, also when no milestone is
 * active, ahead of every milestone that has not started.
 * So a task never waits for one that cannot start before it, and no edge is added to a started task.
 * A file that the docs list of its own repository names ties nothing, while every other file counts, and a folder entry
 * covers the files under it; an entry is compared with its repository (`sharedFiles`), so a file of one repository ties
 * no task of another unless the entry names none. A task still keeps its doc files in its files. The chain edges of every task that has not
 * started, and of a task that fixes main, are dropped and made again from this order, so an edge never outlives the order it was made in; what a person
 * or a planner wrote stays. A settled task holds nothing up: it gains no edge and gives none; nor does a started task
 * whose run failed or stopped, which moves onto main as after any merge when it goes on again. Requirement refs among
 * the depends are left out of the chaining, as the dependency check reads them on the chained result.
 */
export function chainBacklog(
  records: BacklogTaskRecord[],
  milestones: MilestoneRecord[],
  docs: DocsLists,
): ChainedBacklog {
  const starts = milestoneStartOrder(milestones.map((milestone) => ({ ...milestone, id: milestone.id as number })));
  const active = new Set(milestones.filter((milestone) => milestone.status === 'active').map((m) => m.id as number));
  const rank = (record: BacklogTaskRecord) => {
    if (mayStart(record, active)) return 0;
    return record.milestoneId === null ? Infinity : 1 + starts.indexOf(record.milestoneId);
  };
  const open = records
    .filter((record) => !settled(record) && !cannotMove(record))
    .sort((a, b) => rank(a) - rank(b) || a.position - b.position);
  const slugs = new Set(open.map((record) => record.slug));
  const edges = sharedFileEdges(
    open.map((record) => copyOf(record, slugs)),
    docs,
    new Set(open.filter((record) => isStarted(record) || fixesMain(record)).map((record) => record.slug)),
  );
  const tasks = records.map((record) =>
    open.includes(record) && (!isStarted(record) || fixesMain(record)) ? remade(record, edges) : record,
  );
  const touched = tasks.filter((task, index) => task !== records[index]).map((task) => task.slug);
  const decisions = edges
    .filter((edge) => !chainEdges(records.find((record) => record.slug === edge.later)!).includes(edge.earlier))
    .map(decisionLine);
  return { tasks, read: records, touched, decisions };
}

/**
 * Writes what a chained action changed besides its own tasks: every other task whose chain edges changed (`touched`:
 * it gained or lost a chain edge) is held at the revision it was read at, which it keeps, and saved with its remade
 * depends (old chain edges dropped, new ones added). Each new edge is a decision of the actor, so the backlog page
 * shows why a task waits.
 */
export async function saveEdges(
  writers: BacklogWriters,
  chained: ChainedBacklog,
  own: ReadonlySet<string>,
  edit: { backlogId: number; who: string; at: string },
): Promise<void> {
  const remade = chained.tasks.filter((task) => chained.touched.includes(task.slug) && !own.has(task.slug));
  await holdOrRefuse(
    writers,
    chained.read.filter(({ slug }) => remade.some((record) => record.slug === slug)),
  );
  for (const record of remade) {
    await writers.saveTask(record);
  }
  for (const text of chained.decisions) {
    await writers.addDecision({ backlogId: edit.backlogId, text, who: edit.who, createdAt: edit.at });
  }
}
