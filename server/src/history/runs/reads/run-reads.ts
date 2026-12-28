import { In } from 'typeorm';
import type { DataSource, FindOptionsSelect, FindOptionsWhere, Repository } from 'typeorm';
import type { RunBacklog } from '../../../contract/backlog/backlog';
import type { RunEntity } from '../../entities';
import { mergedRunSql } from '../../run-state';
import { rows } from '../../database/raw-query';
import { childLines, children } from '../subtasks/children';
import type { SubtaskLine } from '../subtasks/line';
import { subtaskFingerprint } from '../subtasks/fingerprint';
import type { SubtaskOrders } from '../subtasks/subtask-orders';
import { listDoneEpicsWithOpenSubtasks } from '../subtasks/open-epics';
import { listedRuns, type ListedRun, type RunRow } from './listed-runs';
import { listByKeys, listRuns, taskStateRows, type TaskStateChipRow } from './run-lists';

/** The reads of the run rows: what `RunRepository` extends, so that its writes stay in its own file. */
export class RunReads {
  constructor(
    protected readonly runs: Repository<RunEntity>,
    protected readonly dataSource: DataSource,
    protected readonly subtaskOrders: SubtaskOrders,
  ) {}

  async findRun(key: string): Promise<RunEntity | null> {
    return this.runs.findOne({ where: { key } });
  }

  async findById(id: number): Promise<RunEntity | null> {
    return this.runs.findOne({ where: { id } });
  }

  /** Who started each of the runs, in one read. A run with no row is absent; a run with no starter gives null. */
  async startedByOf(ids: readonly number[]): Promise<Map<number, string | null>> {
    if (ids.length === 0) {
      return new Map();
    }
    const found = await this.runs.find({ select: { id: true, startedBy: true }, where: { id: In([...ids]) } });
    return new Map(found.map((run) => [run.id, run.startedBy]));
  }

  /**
   * Where the run comes from: its backlog, the number of its milestone and its task, read in one statement by the ids
   * the row holds. Nothing is read for a run with no backlog, and none is given for a backlog that is gone.
   */
  async labelOf(
    run: Pick<RunRow, 'backlogId' | 'milestoneId' | 'taskId' | 'fixesMain'>,
  ): Promise<RunBacklog | undefined> {
    if (run.backlogId === null) {
      return undefined;
    }
    const [found] = await rows<{ name: string; milestone: number | null }>(
      this.dataSource,
      `SELECT backlog.name AS name, milestone.number AS milestone FROM backlogs backlog
       LEFT JOIN backlog_milestones milestone ON milestone.id = :milestoneId WHERE backlog.id = :backlogId`,
      { backlogId: run.backlogId, milestoneId: run.milestoneId },
    );
    return found === undefined
      ? undefined
      : {
          name: found.name,
          milestone: found.milestone,
          task: run.taskId as string,
          ...(run.fixesMain === null ? {} : { fixesMain: run.fixesMain }),
        };
  }

  /** The subtask lines of each of the epics, read in one statement, in the task order of each epic's `subtasks` document. */
  async children(epicIds: readonly number[]): Promise<Map<number, SubtaskLine[]>> {
    return children(this.runs, this.subtaskOrders, epicIds);
  }

  /** The subtask lines of one epic, in the task order of its `subtasks` document. */
  async childLines(epic: Pick<RunEntity, 'id'>): Promise<SubtaskLine[]> {
    return childLines(this.runs, this.subtaskOrders, epic);
  }

  /** The whole rows of one epic's subtasks, in the order of `childLines`: the lines first, then each row by its key. */
  async childRuns(epic: Pick<RunEntity, 'id'>): Promise<RunEntity[]> {
    return this.runsOfLines(await this.childLines(epic));
  }

  /** The current rows of subtask lines a caller read before, in the order of the lines: one read by key, no line read again. */
  async runsOfLines(lines: readonly Pick<SubtaskLine, 'key'>[]): Promise<RunEntity[]> {
    const rows = new Map((await this.listByKeys(lines.map((line) => line.key))).map((row) => [row.key, row]));
    return lines.flatMap((line) => rows.get(line.key) ?? []);
  }

  /** The name of the backlog a run holds, by the run's id, in one read by primary keys; none when it holds none. */
  async parentBacklogName(parentRunId: number): Promise<string | undefined> {
    const [found] = await rows<{ name: string }>(
      this.dataSource,
      `SELECT backlog.name AS name FROM runs epic JOIN backlogs backlog ON backlog.id = epic.backlog_id WHERE epic.id = :id`,
      { id: parentRunId },
    );
    return found?.name;
  }

  /** The id and task of the epic's parts that run one of `taskIds`, in one read by the parent's index; none for no task. */
  async partsOfTasks(epic: Pick<RunEntity, 'id'>, taskIds: readonly string[]): Promise<Array<Pick<RunEntity, 'id' | 'taskId'>>> {
    if (taskIds.length === 0) return [];
    return this.runs.find({ where: { parentRunId: epic.id, taskId: In(taskIds) }, select: { id: true, taskId: true } });
  }

  /** The rows of one epic's subtasks without their briefs, in the order of `childLines`. */
  async listedChildRuns(epic: Pick<RunEntity, 'id'>): Promise<ListedRun[]> {
    const lines = await this.childLines(epic);
    if (lines.length === 0) {
      return [];
    }
    const rows = new Map((await this.listedRuns({ key: In(lines.map((line) => line.key)) })).map((row) => [row.key, row]));
    return lines.flatMap((line) => rows.get(line.key) ?? []);
  }

  /** The runs with these ids, in the order of `ids`, with only what a task chip shows, in one statement. */
  async taskStateRows(ids: readonly number[]): Promise<TaskStateChipRow[]> {
    return taskStateRows(this.runs, ids);
  }

  /** The key, revision and state of every subtask of a run: what a pass of the parent sees. */
  async subtaskFingerprint(parent: RunEntity): Promise<string> {
    return subtaskFingerprint(this.runs, this.subtaskOrders, parent);
  }

  async findSubtask(parent: RunEntity, taskId: string): Promise<RunEntity | null> {
    return this.runs.findOne({ where: { parentRunId: parent.id, taskId } });
  }

  /** The ids of the merged runs that have no requirements stored, oldest first. */
  async mergedWithoutRequirements(): Promise<number[]> {
    const found = await rows<{ id: number }>(
      this.dataSource,
      `SELECT r.id AS id FROM runs r WHERE ${mergedRunSql('r')} AND r.requirements_total IS NULL ORDER BY r.id`,
    );
    return found.map(({ id }) => id);
  }

  /** The runs that match `where`, newest first; an array of filters matches a run that fits any of them. With `select` only those columns are read. */
  async listRuns(
    where?: FindOptionsWhere<RunEntity> | FindOptionsWhere<RunEntity>[],
    select?: FindOptionsSelect<RunEntity>,
  ): Promise<RunEntity[]> {
    return listRuns(this.runs, where, select);
  }

  /** The runs that match `where`, newest first, with the head of the prompt and not the prompt: what a list shows. */
  async listedRuns(where?: FindOptionsWhere<RunEntity> | FindOptionsWhere<RunEntity>[]): Promise<ListedRun[]> {
    return listedRuns(this.runs, where);
  }

  /** The runs with these keys, newest first within each chunk of keys. */
  async listByKeys(keys: readonly string[]): Promise<RunEntity[]> {
    return listByKeys(this.runs, keys);
  }

  /** The merged or closed epics that still have a subtask to close: one not done, or one done whose workspace is not freed. Newest first. */
  async listDoneEpicsWithOpenSubtasks(): Promise<RunEntity[]> {
    return listDoneEpicsWithOpenSubtasks(this.runs);
  }
}
