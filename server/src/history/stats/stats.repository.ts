import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, MoreThanOrEqual, Not, Repository } from 'typeorm';
import { type PhaseTimes, timed } from '../../core/output/phase-times';
import { PLAN_CHAT_KIND } from '../../contract/backlog/plan-chat';
import { BacklogMessageEntity, BacklogTurnEntity } from '../backlog/planner.entities';
import { CommandEntity, DocumentEntity, LoopEventEntity, RunEntity, StepStatEntity } from '../entities';
import type { DurationRows } from '../runs/reads/run-durations';
import { ServerStallEntity } from '../waits/server-stall.entities';
import { plannedColumn } from '../run-state';
import { character, textPosition } from '../database/sql-dialect';
import { rows } from '../database/raw-query';
import { loopRows, stepRows, type StatsLoopRow, type StatsStepRow } from './step-rows';
import { statsDocuments, type StatsDocument, type WantedDocuments } from './documents';
import { statsTurns, type StatsTurnRow } from './turns';
import { rangeRunsOf, type FoundRun, type StatsDoneRow, type StatsRunRow } from './range-runs';

export type { StatsDoneRow, StatsRunRow, StatsLoopRow, StatsStepRow };
import { TITLE_MARK_CHARACTERS } from '../documents/title-marks';

/** How much of a prompt is read for the name and the title: both use only its first lines. */
const PROMPT_PREFIX = 4096;

/**
 * The prompt a name and a title need: its first 4096 characters when the first line that has text besides markdown
 * marks ends inside them (a newline follows the first character that is no mark), else the whole text.
 */
const PROMPT_FOR_TITLE = `CASE WHEN ${textPosition(`ltrim(substr(run.prompt, 1, ${PROMPT_PREFIX}), :marks)`, character(10))} > 0
  THEN substr(run.prompt, 1, ${PROMPT_PREFIX}) ELSE run.prompt END`;

const RUN_COLUMNS = `run.id AS id, run.key AS key, run.title AS title, run.parent_run_id AS "parentRunId",
  run.status AS status, run.runtime AS runtime, run.created_at AS "createdAt", run.state AS state,
  ${plannedColumn('run')}, run.merge_outcome AS "mergeOutcome", run.done_at AS "doneAt", run.started_by AS "startedBy",
  run.milestone_id AS "milestoneId",
  run.spent_usd AS "spentUsd", run.active_ms AS "activeMs"`;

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
  /** The backlog planner's turns that ended in the range. */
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
    const counted = await this.counted(since, phases);
    const stalls = await timed(phases, 'stalls', () =>
      this.stalls.find({
        select: { startedAt: true, durationMs: true, kind: true },
        where: since === null ? {} : { startedAt: MoreThanOrEqual(since) },
        order: { id: 'ASC' },
      }),
    );
    const person = await timed(phases, 'person', () => this.personRows(since));
    const wantedDocuments = wanted(counted.runs);
    const read = await timed(phases, 'documents', () => statsDocuments(this.documents, since, wantedDocuments));
    const planChats = read.filter(({ kind }) => kind === PLAN_CHAT_KIND).map(({ body }) => body);
    const documents = read.filter(({ kind }) => kind !== PLAN_CHAT_KIND);
    return { ...counted, stalls, person: { ...person, planChats }, documents };
  }

  /**
   * The rows the counting rule counts for a range, each table read in one statement: the runs, the step rows with their
   * log rows, the loop rows and the backlog planner's turns. No document, person or stall is read.
   */
  async counted(since: string | null, phases?: PhaseTimes): Promise<CountedReading> {
    const { firstRunAt, runs, doneRuns } = await timed(phases, 'runs', () => this.runRows(since));
    const turns = await timed(phases, 'turns', () => statsTurns(this.turns, since));
    const runIds = runs.map((run) => run.id);
    const { steps, durationRows } = await timed(phases, 'steps', () => stepRows(this.steps.manager, { since, runIds }));
    const loops = await timed(phases, 'loops', () => loopRows(this.loops.manager, { since, runIds }));
    return { firstRunAt, runs, doneRuns, steps, turns, loops, durationRows };
  }

  /**
   * The runs of the range and when the first run of all started, in one statement: each run with the prompt its name and
   * title need. The runs are those created at `since` or later and those done since (the merges are theirs). The first
   * run's time rides on a row of its own when no run is wanted.
   */
  private async runRows(
    since: string | null,
  ): Promise<{ firstRunAt: string | null; runs: StatsRunRow[]; doneRuns: StatsDoneRow[] }> {
    const wanted = since === null ? ['TRUE'] : ['run.created_at >= :since', 'run.done_at >= :since'];
    const found = await rows<FoundRun>(
      this.runs.manager,
      `SELECT earliest.at AS "firstRunAt", ${RUN_COLUMNS}, ${PROMPT_FOR_TITLE} AS prompt
         FROM (SELECT MIN(created_at) AS at FROM runs) earliest
         LEFT JOIN runs run ON (${wanted.join(' OR ')})
         ORDER BY run.id`,
      { marks: TITLE_MARK_CHARACTERS, since },
    );
    return rangeRunsOf(found, since);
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
