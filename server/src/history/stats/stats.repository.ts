import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, MoreThanOrEqual, Not, Repository } from 'typeorm';
import { PLAN_CHAT_KIND } from '../../contract/backlog/plan-chat';
import { BacklogMessageEntity, BacklogTurnEntity } from '../backlog/planner.entities';
import { CommandEntity, DocumentEntity, LoopEventEntity, RunEntity, StepStatEntity } from '../entities';
import type { DurationRows } from '../runs/run-durations';
import { ServerStallEntity } from '../waits/server-stall.entities';
import { plannedColumn, taskStateColumn } from '../run-state';
import { placeholders } from '../database/sql-placeholders';
import { statsDocuments, type StatsDocument, type WantedDocuments } from './documents';
import { statsTurns, type StatsTurnRow } from './turns';
import type { StatsTaskRow } from './milestone-tasks';
import { rangeRunsOf, type FoundRun, type StatsDoneRow, type StatsRunRow } from './range-runs';

export type { StatsDoneRow, StatsRunRow };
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
  ${plannedColumn('run')}, run.merge_outcome AS mergeOutcome, run.done_at AS doneAt, run.started_by AS startedBy`;

/** The columns of the runs that hold a task of an active milestone, and the milestone and backlog they belong to. */
const TASK_COLUMNS = `run.backlog_id AS backlogId, run.milestone_id AS milestoneId, run.task_id AS taskId,
  run.position AS position, ${taskStateColumn('run')} AS taskState, run.depends_refs AS dependsRefs,
  milestone.number AS milestoneNumber, milestone.title AS milestoneTitle, backlog.name AS backlogName,
  (milestone.status = 'active') AS inActiveMilestone,
  CASE WHEN milestone.status = 'active' THEN (
    SELECT group_concat(depended.task_id, char(31)) FROM run_dependencies link
    JOIN runs depended ON depended.id = link.depends_on_run_id WHERE link.run_id = run.id
  ) END AS dependencySlugs`;

const TASK_JOINS = `LEFT JOIN backlog_milestones milestone ON milestone.id = run.milestone_id
  LEFT JOIN backlogs backlog ON backlog.id = run.backlog_id`;

/** A run of an active milestone is wanted whether or not it is in the range. */
const ACTIVE_MILESTONE_RUN = `run.milestone_id IN (SELECT id FROM backlog_milestones WHERE status = 'active')`;

/** What a step read carries besides the step row: what tells a visit from a ping, and the times durations need. */
interface StepRowExtras {
  ping: 0 | 1;
  statId: number;
  callId: number;
  stepStartedAt: string | null;
  startedAt: string;
  reportMs: number | null;
}

export type StatsStepRow = Pick<
  StepStatEntity,
  | 'runId'
  | 'step'
  | 'model'
  | 'effort'
  | 'status'
  | 'killReason'
  | 'usd'
  | 'tokensIn'
  | 'tokensOut'
  | 'durationMs'
  | 'finishedAt'
  | 'shellEdits'
> & {
  /** The runtime the step ran on: its own, else its run's. */
  runtime: string;
  /** A keep-warm ping of the run: its cost counts, it is no visit and has no agent time. */
  ping?: true;
};

export type StatsLoopRow = Pick<LoopEventEntity, 'runId' | 'counter' | 'reason' | 'createdAt'> &
  Partial<Pick<LoopEventEntity, 'detail'>>;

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
  /** The backlog planner's turns that ended in the range, and those of the active milestones when they were asked for. */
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
  /** The runs that hold a task of an active milestone; empty unless they were asked for. */
  tasks: StatsTaskRow[];
}

/** What `counted` reads besides the runs created in the range. */
interface CountedScope {
  /** The top-level runs done in the range, whenever they were created, and their subtasks, are listed as runs. */
  mergedRuns?: boolean;
  /** The tasks of the active milestones come with the runs, and the turns of those milestones with the turns. */
  activeMilestones?: boolean;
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
  ): Promise<StatsReading> {
    const counted = await this.counted(since);
    const stalls = await this.stalls.find({
      select: { startedAt: true, durationMs: true, kind: true },
      where: since === null ? {} : { startedAt: MoreThanOrEqual(since) },
      order: { id: 'ASC' },
    });
    const person = await this.personRows(since);
    const read = await statsDocuments(this.documents, since, wanted(counted.runs));
    const planChats = read.filter(({ kind }) => kind === PLAN_CHAT_KIND).map(({ body }) => body);
    const documents = read.filter(({ kind }) => kind !== PLAN_CHAT_KIND);
    const { tasks: _tasks, ...rows } = counted;
    return { ...rows, stalls, person: { ...person, planChats }, documents };
  }

  /**
   * The rows the counting rule counts for a range, each table read in one statement: the runs, the step rows with their
   * log rows, the loop rows and the backlog planner's turns. No document, person or stall is read.
   */
  async counted(since: string | null, scope: CountedScope = {}): Promise<CountedReading> {
    const { firstRunAt, runs, doneRuns, tasks } = await this.runRows(since, scope);
    const turns = await statsTurns(this.turns, since, [...new Set(tasks.map((task) => task.milestoneId))]);
    const { steps, durationRows } = await this.stepRows(
      since,
      runs.map((run) => run.id),
    );
    const loops = await this.loopRows(
      since,
      runs.map((run) => run.id),
    );
    return { firstRunAt, runs, doneRuns, steps, turns, loops, durationRows, tasks };
  }

  /** The loop rows recorded at `since` or later and those of the runs with these ids (every loop row for a null `since`). */
  private loopRows(since: string | null, runIds: number[]): Promise<StatsLoopRow[]> {
    if (since === null && runIds.length === 0) {
      return Promise.resolve([]);
    }
    const wanted = [
      ...(since === null ? ['1'] : ['created_at >= ?']),
      ...(since === null || runIds.length === 0 ? [] : [`run_id IN (${placeholders(runIds)})`]),
    ];
    return this.loops.manager.query(
      `SELECT run_id AS runId, counter, reason, detail, created_at AS createdAt FROM loop_events
       WHERE ${wanted.join(' OR ')} ORDER BY id`,
      since === null ? [] : [since, ...runIds],
    );
  }

  /**
   * The runs of the range and when the first run of all started, in one statement: each run with the prompt its name and
   * title need. Besides the runs created at `since` or later it reads the runs done since (the merges are theirs) and, as
   * `scope` asks, the subtasks of those and the runs that hold a task of an active milestone. The first run's time
   * rides on a row of its own when no run is wanted.
   */
  private async runRows(
    since: string | null,
    scope: CountedScope,
  ): Promise<{ firstRunAt: string | null; runs: StatsRunRow[]; doneRuns: StatsDoneRow[]; tasks: StatsTaskRow[] }> {
    const { mergedRuns = false, activeMilestones = false } = scope;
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
      `SELECT earliest.at AS firstRunAt, ${RUN_COLUMNS}, ${activeMilestones ? `${TASK_COLUMNS}, ` : ''}${PROMPT_FOR_TITLE} AS prompt
         FROM (SELECT MIN(created_at) AS at FROM runs) earliest
         LEFT JOIN runs run ON (${[...wanted, ...(activeMilestones ? [ACTIVE_MILESTONE_RUN] : [])].join(' OR ')})
         ${activeMilestones ? TASK_JOINS : ''}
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

  /**
   * The step rows that finished at `since` or later and those of the runs with these ids (every step row for a null
   * `since`), in one statement, as plain rows: no entity is built for each of thousands. A visit's cost and tokens are the sums of the log rows linked to it, and its
   * code-review report time the sum of the exchanges that are no helper's. The run's pings follow the visits, one row
   * each. Every row carries the runtime it ran on: its own, else its run's. The visits also come as the rows the working time is summed from.
   */
  private async stepRows(
    since: string | null,
    runIds: number[],
  ): Promise<{ steps: StatsStepRow[]; durationRows: DurationRows }> {
    const listed = placeholders(runIds);
    const pingFinished = `CASE WHEN call.finished_at = '' THEN call.started_at ELSE call.finished_at END`;
    const wantedSteps = `SELECT id FROM step_stats WHERE run_id IN (${listed}) OR finished_at >= ?`;
    const logScope = since === null ? '' : ` AND step_stat_id IN (${wantedSteps})`;
    const visitScope = since === null ? '' : ` WHERE step.id IN (${wantedSteps})`;
    const pingScope = since === null ? '' : ` AND (run.id IN (${listed}) OR ${pingFinished} >= ?)`;
    const rows: (Omit<StatsStepRow, 'ping'> & StepRowExtras)[] = await this.steps.manager.query(
      `SELECT 0 AS ping, step.id AS statId, 0 AS callId, step.run_id AS runId, step.step AS step, COALESCE(NULLIF(step.runtime, ''), run.runtime) AS runtime,
         step.model AS model, step.effort AS effort, step.status AS status, step.kill_reason AS killReason,
         COALESCE(log.usd, 0) AS usd, COALESCE(log.tokensIn, 0) AS tokensIn, COALESCE(log.tokensOut, 0) AS tokensOut,
         step.duration_ms AS durationMs, step.finished_at AS finishedAt, step.shell_edits AS shellEdits,
         step.step_started_at AS stepStartedAt, step.started_at AS startedAt, log.reportMs AS reportMs
       FROM step_stats step
       JOIN runs run ON run.id = step.run_id
       LEFT JOIN (
         SELECT step_stat_id, SUM(own_usd) AS usd,
           SUM(input_tokens + cache_read_tokens + cache_write_tokens) AS tokensIn, SUM(output_tokens) AS tokensOut,
           SUM(CASE WHEN kind <> 'helper' THEN duration_ms END) AS reportMs
         FROM agent_exchanges WHERE step_stat_id > 0${logScope} GROUP BY step_stat_id
       ) log ON log.step_stat_id = step.id${visitScope}
       UNION ALL
       SELECT 1, 0, call.id, run.id, COALESCE(call.step, ''), COALESCE(NULLIF(call.runtime, ''), run.runtime), call.model, call.effort, 'done', NULL,
         call.own_usd, call.input_tokens + call.cache_read_tokens + call.cache_write_tokens, call.output_tokens,
         0, ${pingFinished}, 0, NULL, NULL, NULL
       FROM agent_exchanges call JOIN runs run ON run.key = call.run_key
       WHERE call.kind = 'ping'${pingScope}
       ORDER BY ping, statId, callId`,
      since === null ? [] : [...runIds, since, ...runIds, since, ...runIds, since],
    );
    const steps: StatsStepRow[] = [];
    const stats: DurationRows['stats'] = [];
    const reportMs = new Map<number, number>();
    for (const row of rows) {
      // Plain assignments: this loop runs once for every step row of the range.
      const step: StatsStepRow = {
        runId: row.runId,
        step: row.step,
        runtime: row.runtime,
        model: row.model,
        effort: row.effort,
        status: row.status,
        killReason: row.killReason,
        usd: row.usd,
        tokensIn: row.tokensIn,
        tokensOut: row.tokensOut,
        durationMs: row.durationMs,
        finishedAt: row.finishedAt,
        shellEdits: row.shellEdits,
      };
      if (row.ping) {
        steps.push({ ...step, ping: true });
        continue;
      }
      steps.push(step);
      stats.push({
        id: row.statId,
        runId: row.runId,
        step: row.step,
        durationMs: row.durationMs,
        stepStartedAt: row.stepStartedAt,
        startedAt: row.startedAt,
        finishedAt: row.finishedAt,
      });
      if (row.reportMs !== null) {
        reportMs.set(row.statId, Number(row.reportMs) || 0);
      }
    }
    return { steps, durationRows: { stats, reportMs } };
  }
}
