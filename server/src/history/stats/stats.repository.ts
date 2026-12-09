import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, MoreThanOrEqual, Not, Repository } from 'typeorm';
import type { PhaseTimes } from '../../core/output/phase-times';
import { PLAN_CHAT_KIND } from '../../contract/backlog/plan-chat';
import { BacklogMessageEntity, BacklogTurnEntity } from '../backlog/planner.entities';
import { CommandEntity, DocumentEntity, LoopEventEntity, RunEntity, StepStatEntity } from '../entities';
import type { DurationRows } from '../runs/run-durations';
import { ServerStallEntity } from '../waits/server-stall.entities';
import { plannedColumn, taskStateColumn } from '../run-state';
import { placeholders } from '../database/sql-placeholders';
import { loopRows, stepRows, type StatsLoopRow, type StatsStepRow } from './step-rows';
import { statsDocuments, type StatsDocument, type WantedDocuments } from './documents';
import { changedTurns, statsTurns, turnFloor, type StatsTurnRow, type TurnFloor } from './turns';
import type { StatsTaskRow } from './milestone-tasks';
import { rangeRunsOf, type FoundRun, type StatsDoneRow, type StatsRunRow } from './range-runs';

export type { StatsDoneRow, StatsRunRow, StatsLoopRow, StatsStepRow };
import { TITLE_MARK_CHARACTERS } from '../documents/title-marks';

/** How much of a prompt is read for the name and the title: both use only its first lines. */
const PROMPT_PREFIX = 4096;

/**
 * The prompt a name and a title need: its first 4096 characters when the first line that has text besides markdown
 * marks ends inside them (a newline follows the first character that is no mark), else the whole text.
 */
const PROMPT_FOR_TITLE = `CASE WHEN instr(ltrim(substr(run.prompt, 1, ${PROMPT_PREFIX}), ?), char(10)) > 0
  THEN substr(run.prompt, 1, ${PROMPT_PREFIX}) ELSE run.prompt END`;

const RUN_COLUMNS = `run.id AS id, run.key AS key, run.title AS title, run.parent_run_id AS parentRunId,
  run.status AS status, run.runtime AS runtime, run.created_at AS createdAt, run.state AS state,
  ${plannedColumn('run')}, run.merge_outcome AS mergeOutcome, run.done_at AS doneAt, run.started_by AS startedBy,
  run.milestone_id AS milestoneId`;

/** The columns of the runs that hold a task of a milestone, and the milestone and backlog they belong to. */
const TASK_COLUMNS = `run.backlog_id AS backlogId, run.task_id AS taskId, run.task_note AS taskNote,
  run.position AS position, ${taskStateColumn('run')} AS taskState, run.depends_refs AS dependsRefs,
  milestone.number AS milestoneNumber, milestone.title AS milestoneTitle, milestone.status AS milestoneStatus,
  backlog.name AS backlogName, (run.milestone_id IS NOT NULL) AS inMilestone,
  CASE WHEN milestone.status = 'active' THEN (
    SELECT group_concat(depended.task_id, char(31)) FROM run_dependencies link
    JOIN runs depended ON depended.id = link.depends_on_run_id WHERE link.run_id = run.id
  ) END AS dependencySlugs`;

const TASK_JOINS = `LEFT JOIN backlog_milestones milestone ON milestone.id = run.milestone_id
  LEFT JOIN backlogs backlog ON backlog.id = run.backlog_id`;

/** A run that holds a task of a milestone is wanted whether or not it is in the range. */
const MILESTONE_RUN = 'run.milestone_id IS NOT NULL';

export type StatsStallRow = Pick<ServerStallEntity, 'startedAt' | 'durationMs' | 'kind'>;

/** What people wrote since a time, as raw rows: the counting is the caller's. */
export interface StatsPersonRows {
  /** Answer commands with a person. `id` is the key suffix (`message-<id>`) of the plan chat entry the same answer wrote. */
  answers: { id: string; createdAt: string }[];
  /** The latest plan chat of each run that changed since, when written since. */
  planChats: string[];
  /** Messages a person wrote to a backlog's planner. */
  backlogMessages: { createdAt: string }[];
}

/** What `read` gives besides the rows: the step rows' times for the working time, and the documents the report counts. */
interface StatsReading extends StatsRows {
  durationRows: DurationRows;
  /** The latest document of each kind asked for, of each run asked for, oldest first. No plan chat is among them. */
  documents: StatsDocument[];
}

/** What the one counting rule counts, read for a range. */
interface RangeRows {
  /** When the first run of all started, or null before any. A range never reaches back past it. */
  firstRunAt: string | null;
  runs: StatsRunRow[];
  /** The top-level runs done at the range's start or later, whenever they were created. */
  doneRuns: StatsDoneRow[];
  /** The step rows that finished in the range, and every step row of the runs listed. */
  steps: StatsStepRow[];
  /** The backlog planner's turns that ended in the range, and those of the milestones when they were asked for. */
  turns: StatsTurnRow[];
  /** The loop rows recorded in the range, and every loop row of the runs listed. */
  loops: StatsLoopRow[];
}

export interface StatsRows extends RangeRows {
  stalls: StatsStallRow[];
  person: StatsPersonRows;
}

/** What `counted` gives: the rows of the counting and the step rows' times for the working time. */
interface CountedReading extends RangeRows {
  durationRows: DurationRows;
  /** The runs that hold a task of a milestone; empty unless they were asked for. */
  tasks: StatsTaskRow[];
}

/** What `families` gives: every row of the runs of some families, with no range. */
export type FamilyRows = Pick<CountedReading, 'runs' | 'doneRuns' | 'steps' | 'loops' | 'durationRows'>;

/** What `counted` reads besides the runs created in the range. */
interface CountedScope {
  /** The top-level runs done in the range, whenever they were created, and their subtasks, are listed as runs. */
  mergedRuns?: boolean;
  /** The tasks of the milestones come with the runs, and the turns of those milestones with the turns. */
  milestones?: boolean;
}

/** The turns of a milestone are counted whatever their time only while it is active: the Overview's period figures rest on it. */
function activeMilestoneIds(tasks: StatsTaskRow[]): number[] {
  return [...new Set(tasks.filter((task) => task.milestoneStatus === 'active').map((task) => task.milestoneId))];
}

/** The rows the statistics are counted from. Reads only; the counting is the caller's. */
@Injectable()
export class StatsRepository {
  constructor(
    @InjectRepository(RunEntity) private readonly runs: Repository<RunEntity>,
    @InjectRepository(StepStatEntity) private readonly steps: Repository<StepStatEntity>,
    @InjectRepository(LoopEventEntity) private readonly loops: Repository<LoopEventEntity>,
    @InjectRepository(ServerStallEntity) private readonly stalls: Repository<ServerStallEntity>,
    @InjectRepository(CommandEntity) private readonly commands: Repository<CommandEntity>,
    @InjectRepository(DocumentEntity) private readonly documents: Repository<DocumentEntity>,
    @InjectRepository(BacklogMessageEntity) private readonly backlogMessages: Repository<BacklogMessageEntity>,
    @InjectRepository(BacklogTurnEntity) private readonly turns: Repository<BacklogTurnEntity>,
  ) {}

  /**
   * The runs created at `since` or later (every run when null), with their returns, the step rows that finished at
   * `since` or later besides their own, the runs done since, and the backlog planner's turns that ended since.
   */
  async rows(since: string | null): Promise<StatsRows> {
    const { firstRunAt, runs, doneRuns, steps, turns, loops, stalls, person } = await this.read(since);
    return { firstRunAt, runs, doneRuns, steps, turns, loops, stalls, person };
  }

  /**
   * What `rows` gives, and with it the step rows' times for the working time and the documents. `wanted` names, from
   * the runs read, the documents to read besides the plan chats: all of them come in one statement.
   */
  async read(
    since: string | null,
    wanted: (runs: StatsRunRow[]) => WantedDocuments[] = () => [],
    phases?: PhaseTimes,
  ): Promise<StatsReading> {
    const counted = await this.counted(since, {}, phases);
    const stalls = await this.time(phases, 'stalls', () =>
      this.stalls.find({
        select: { startedAt: true, durationMs: true, kind: true },
        where: since === null ? {} : { startedAt: MoreThanOrEqual(since) },
        order: { id: 'ASC' },
      }),
    );
    const person = await this.time(phases, 'person', () => this.personRows(since));
    const wantedDocuments = wanted(counted.runs);
    const read = await this.time(phases, 'documents', () => statsDocuments(this.documents, since, wantedDocuments));
    const planChats = read.filter(({ kind }) => kind === PLAN_CHAT_KIND).map(({ body }) => body);
    const documents = read.filter(({ kind }) => kind !== PLAN_CHAT_KIND);
    const { tasks: _tasks, ...rows } = counted;
    return { ...rows, stalls, person: { ...person, planChats }, documents };
  }

  /**
   * The rows the counting rule counts for a range, each table read in one statement: the runs, the step rows with their
   * log rows, the loop rows and the backlog planner's turns. No document, person or stall is read.
   */
  async counted(since: string | null, scope: CountedScope = {}, phases?: PhaseTimes): Promise<CountedReading> {
    const { firstRunAt, runs, doneRuns, tasks } = await this.time(phases, 'runs', () => this.runRows(since, scope));
    const turns = await this.time(phases, 'turns', () => statsTurns(this.turns, since, activeMilestoneIds(tasks)));
    const runIds = runs.map((run) => run.id);
    const { steps, durationRows } = await this.time(phases, 'steps', () =>
      stepRows(this.steps.manager, { since, runIds }),
    );
    const loops = await this.time(phases, 'loops', () => loopRows(this.loops.manager, { since, runIds }));
    return { firstRunAt, runs, doneRuns, steps, turns, loops, durationRows, tasks };
  }

  /** Runs the read, and adds its time to the phase when the caller keeps phase times. */
  private time<T>(phases: PhaseTimes | undefined, name: string, work: () => Promise<T>): Promise<T> {
    return phases === undefined ? work() : phases.time(name, work);
  }

  /**
   * Every run of the families (a top-level run and its subtasks) that hold the runs with these keys, with all their step
   * rows, loop rows and duration rows, in a fixed number of statements, each filtered by those runs' ids or keys. The
   * done runs come with no range: the caller applies its own.
   */
  async families(runKeys: string[]): Promise<FamilyRows> {
    const empty: FamilyRows = {
      runs: [],
      doneRuns: [],
      steps: [],
      loops: [],
      durationRows: { stats: [], reportMs: new Map() },
    };
    if (runKeys.length === 0) {
      return empty;
    }
    const tops = `SELECT COALESCE(parent_run_id, id) FROM runs WHERE key IN (${placeholders(runKeys)})`;
    const found: FoundRun[] = await this.runs.manager.query(
      `SELECT ${RUN_COLUMNS}, ${PROMPT_FOR_TITLE} AS prompt FROM runs run
         WHERE run.id IN (${tops}) OR run.parent_run_id IN (${tops}) ORDER BY run.id`,
      [TITLE_MARK_CHARACTERS, ...runKeys, ...runKeys],
    );
    const { runs, doneRuns } = rangeRunsOf(
      found.map((row) => ({ ...row, firstRunAt: null })),
      null,
      false,
    );
    const scope = { since: null, runIds: runs.map((run) => run.id), onlyRuns: true };
    const { steps, durationRows } = await stepRows(this.steps.manager, scope);
    const loops = await loopRows(this.loops.manager, scope);
    return { runs, doneRuns, steps, loops, durationRows };
  }

  /** The tasks of every milestone with their task state, as `counted` gives them for `milestones`. */
  async milestoneTasks(): Promise<StatsTaskRow[]> {
    const found: FoundRun[] = await this.runs.manager.query(
      `SELECT ${RUN_COLUMNS}, ${TASK_COLUMNS}, ${PROMPT_FOR_TITLE} AS prompt FROM runs run ${TASK_JOINS}
         WHERE ${MILESTONE_RUN} ORDER BY run.id`,
      [TITLE_MARK_CHARACTERS],
    );
    return rangeRunsOf(
      found.map((row) => ({ ...row, firstRunAt: null })),
      null,
      false,
    ).tasks;
  }

  /** The backlog planner's turns with an id after `afterId` and those with the ids listed, oldest first. */
  changedTurns(afterId: number, openIds: number[]): Promise<StatsTurnRow[]> {
    return changedTurns(this.turns, afterId, openIds);
  }

  /** The highest id of a backlog planner turn (0 when there is none) and the ids of the turns still running. */
  turnFloor(): Promise<TurnFloor> {
    return turnFloor(this.turns);
  }

  /**
   * The runs of the range and when the first run of all started, in one statement: each run with the prompt its name and
   * title need. Besides the runs created at `since` or later it reads the runs done since (the merges are theirs) and, as
   * `scope` asks, the subtasks of those and the runs that hold a task of a milestone. The first run's time
   * rides on a row of its own when no run is wanted.
   */
  private async runRows(
    since: string | null,
    scope: CountedScope,
  ): Promise<{ firstRunAt: string | null; runs: StatsRunRow[]; doneRuns: StatsDoneRow[]; tasks: StatsTaskRow[] }> {
    const { mergedRuns = false, milestones = false } = scope;
    const wanted =
      since === null
        ? ['1']
        : [
            'run.created_at >= ?',
            'run.done_at >= ?',
            ...(mergedRuns
              ? [`run.parent_run_id IN (SELECT id FROM runs WHERE parent_run_id IS NULL AND done_at >= ?)`]
              : []),
          ];
    const found: FoundRun[] = await this.runs.manager.query(
      `SELECT earliest.at AS firstRunAt, ${RUN_COLUMNS}, ${milestones ? `${TASK_COLUMNS}, ` : ''}${PROMPT_FOR_TITLE} AS prompt
         FROM (SELECT MIN(created_at) AS at FROM runs) earliest
         LEFT JOIN runs run ON (${[...wanted, ...(milestones ? [MILESTONE_RUN] : [])].join(' OR ')})
         ${milestones ? TASK_JOINS : ''}
         ORDER BY run.id`,
      [TITLE_MARK_CHARACTERS, ...(since === null ? [] : wanted.map(() => since))],
    );
    return rangeRunsOf(found, since, mergedRuns);
  }

  /** What people wrote at `since` or later (ever when null): answers and backlog messages. The plan chats come with the documents. */
  private async personRows(since: string | null): Promise<Omit<StatsPersonRows, 'planChats'>> {
    const recent = since === null ? {} : { createdAt: MoreThanOrEqual(since) };
    const answers = await this.commands.find({
      select: { id: true, createdAt: true },
      where: { type: 'answer', actor: Not(IsNull()), ...recent },
      order: { createdAt: 'ASC' },
    });
    const backlogMessages = await this.backlogMessages.find({
      select: { createdAt: true },
      where: { author: 'person', kind: 'message', ...recent },
      order: { id: 'ASC' },
    });
    return { answers, backlogMessages };
  }
}
