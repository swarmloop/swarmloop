import type { MainAtStart, StoredAgents } from '../../contract/api';
import { Column, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';
import type { ActiveParts } from './reads/active-duration';

/** The run columns that only the writers of the rows they are summed from set; a run copy never writes them. */
export const KEPT_RUN_FIELDS = [
  'spentUsd',
  'tokens',
  'activeMs',
  'cpuPeak',
  'memPeak',
  'returns',
  'subtasksUsd',
  'subtasksTokens',
  'subtasksReturns',
  'subtasksActiveMs',
  'subtasksShellEdits',
  'activeParts',
  'shellEdits',
  'requirementsMet',
  'requirementsTotal',
  'checksMs',
  'ciMs',
] as const;

@Entity('runs')
@Index('IDX_runs_parent_run_id', ['parentRunId'])
@Index('IDX_runs_status', ['status'])
@Index('IDX_runs_state', ['state'])
@Index('IDX_runs_milestone_id', ['milestoneId'])
@Index('IDX_runs_created_at', ['createdAt'])
@Index('IDX_runs_done_at', ['doneAt'])
@Index('IDX_runs_top_created_at', ['createdAt'], { where: '"parent_run_id" IS NULL' })
@Index('IDX_runs_last_merge', ['backlogId', 'doneAt'], {
  where: "task_status = 'merged' AND parent_run_id IS NULL AND done_at IS NOT NULL",
})
@Index('IDX_runs_tuning_merge', ['backlogId', 'doneAt'], {
  where: `"tunes_checks" IS NOT NULL AND "task_status" = 'merged' AND "parent_run_id" IS NULL AND "done_at" IS NOT NULL`,
})
@Index('IDX_runs_settled_loose', ['backlogId', 'taskStatus', 'createdAt'], {
  where: "milestone_id IS NULL AND task_status IN ('merged', 'skipped')",
})
@Index('IDX_runs_settled_created', ['backlogId', 'milestoneId', 'taskStatus', 'createdAt'])
@Index('IDX_runs_settled_done', ['backlogId', 'milestoneId', 'taskStatus', 'doneAt'])
@Index('IDX_runs_open_tasks', ['backlogId'], {
  where: `"task_status" IS NULL OR "task_status" NOT IN ('merged', 'skipped')`,
})
@Index('IDX_runs_running_owner', ['ownerInstance'], { where: `"status" = 'running'` })
@Index('IDX_runs_workspace_kept', ['createdAt', 'id'], { where: `"workspace" IS NULL` })
@Index('IDX_runs_files_kept', ['createdAt', 'id'], { where: `"files_removed_at" IS NULL` })
@Index('IDX_runs_wakeable', ['createdAt', 'id'], {
  where: `"status" = 'waiting' OR ("status" <> 'running' AND "state" IS NULL) OR ("status" <> 'running' AND "state" <> 'done')`,
})
@Index('IDX_runs_backlog_task', ['backlogId', 'taskId'], { unique: true, where: '"backlog_id" IS NOT NULL' })
export class RunEntity {
  @PrimaryGeneratedColumn()
  id!: number;

  @Column({ unique: true })
  key!: string;

  @Column()
  status!: string;

  @Column({ name: 'current_step' })
  currentStep!: string;

  /** Who works the claimed step: the step's agent, or the server's split pass over an epic's parts. Every claim writes it. */
  @Column({ type: 'text', default: 'agent' })
  runner!: 'agent' | 'split';

  @Column()
  runtime!: string;

  @Column({ name: 'code_host' })
  codeHost!: string;

  @Column({ name: 'attempts_review', type: 'integer', default: 0 })
  attemptsReview!: number;

  @Column({ name: 'attempts_pipeline', type: 'integer', default: 0 })
  attemptsPipeline!: number;

  @Column({ name: 'attempts_checks', type: 'integer', default: 0 })
  attemptsChecks!: number;

  @Column({ name: 'agent_calls', type: 'integer', default: 0 })
  agentCalls!: number;

  @Column({ name: 'spent_usd', type: 'double precision', default: 0 })
  spentUsd!: number;

  /** Kept figure: every token of the run's call rows, written by the one writer of those rows. */
  @Column({ type: 'integer', default: 0 })
  tokens!: number;

  /** Kept figure: the active time of the run by the one rule of run-durations.ts. */
  @Column({ name: 'active_ms', type: 'integer', default: 0 })
  activeMs!: number;

  /** Kept figure: the highest CPU peak of the run's step rows. */
  @Column({ name: 'cpu_peak', type: 'double precision', default: 0 })
  cpuPeak!: number;

  /** Kept figure: the highest memory peak of the run's step rows. */
  @Column({ name: 'mem_peak', type: 'integer', default: 0 })
  memPeak!: number;

  /** Kept figure: the returns of the run's loop rows. */
  @Column({ type: 'integer', default: 0 })
  returns!: number;

  /** Kept figure: the spend of the run's direct subtasks, added by the writer of their call rows. */
  @Column({ name: 'subtasks_usd', type: 'double precision', default: 0 })
  subtasksUsd!: number;

  /** Kept figure: the tokens of the run's direct subtasks. */
  @Column({ name: 'subtasks_tokens', type: 'integer', default: 0 })
  subtasksTokens!: number;

  /** Kept figure: the returns of the run's direct subtasks. */
  @Column({ name: 'subtasks_returns', type: 'integer', default: 0 })
  subtasksReturns!: number;

  /** Kept figure: the active time of the run's direct subtasks. */
  @Column({ name: 'subtasks_active_ms', type: 'integer', default: 0 })
  subtasksActiveMs!: number;

  /** Kept figure: the shell edits of the run's direct subtasks, added by the writer of their step rows. */
  @Column({ name: 'subtasks_shell_edits', type: 'integer', default: 0 })
  subtasksShellEdits!: number;

  /** Kept figure: the shell edits of the run's step rows. */
  @Column({ name: 'shell_edits', type: 'integer', default: 0 })
  shellEdits!: number;

  /** Kept figure: what the active-time rule needs from the run's earlier visits, so a new visit adds only its part. */
  @Column({ name: 'active_parts', type: 'jsonb', nullable: true })
  activeParts!: ActiveParts | null;

  /** Kept figure: the requirements the run's merge met. Null until the run merges and the figure is kept. */
  @Column({ name: 'requirements_met', type: 'integer', nullable: true })
  requirementsMet!: number | null;

  /** Kept figure: the requirements of the run's brief. Null until the run merges and the figure is kept. */
  @Column({ name: 'requirements_total', type: 'integer', nullable: true })
  requirementsTotal!: number | null;

  /** Kept figure: the time of the run's checks visits, added by the visit writer. */
  @Column({ name: 'checks_ms', type: 'integer', default: 0 })
  checksMs!: number;

  /** Kept figure: the time of the run's pipeline visits, added by the visit writer. */
  @Column({ name: 'ci_ms', type: 'integer', default: 0 })
  ciMs!: number;

  /** Kept figure: the agents the run's visits ran on, added by the visit writer. The run's own agent is not among them unless a visit ran on it. */
  @Column({ type: 'jsonb', default: () => "'[]'" })
  runtimes!: string[];

  @Column({ name: 'target_path', type: 'text', nullable: true })
  targetPath!: string | null;

  @Column({ type: 'text', nullable: true })
  projects!: string | null;

  @Column({ name: 'owner_pid', type: 'integer', nullable: true })
  ownerPid!: number | null;

  @Column({ type: 'integer', default: 0 })
  revision!: number;

  /** Grows by one when a Replay or a Rebase is accepted. A gate counts only for the generation it was written in. */
  @Column({ type: 'integer', default: 0 })
  generation!: number;

  /** 'removed' after retention took the worktrees of a done run; the next action recreates them. */
  @Column({ type: 'text', nullable: true })
  workspace!: string | null;

  /** What the last pass of a split parent saw of its subtasks; null before the first pass. */
  @Column({ name: 'subtask_fingerprint', type: 'text', nullable: true })
  subtaskFingerprint!: string | null;

  @Column({ name: 'active_attempt', type: 'text', nullable: true })
  activeAttempt!: string | null;

  @Column({ name: 'owner_instance', type: 'text', nullable: true })
  ownerInstance!: string | null;

  /** When the server that owned the run got a stop signal and left it. A claim clears it. Null for any other run. */
  @Column({ name: 'left_at', type: 'text', nullable: true })
  leftAt!: string | null;

  /** The honest state of the run. Null on a row written before it existed; the row-only derivation in run-state.ts reads those. */
  @Column({ type: 'text', nullable: true })
  state!: string | null;

  /** JSON `{ code, message }` for the state. */
  @Column({ name: 'state_reason', type: 'text', nullable: true })
  stateReason!: string | null;

  /** JSON `MergeOutcome` of a done run whose merge requests ended. Null while it waits for a merge. */
  @Column({ name: 'merge_outcome', type: 'text', nullable: true })
  mergeOutcome!: string | null;

  /** When the merge watch first saw the run done. The 30-day wait and the time to merge count from it. */
  @Column({ name: 'done_at', type: 'text', nullable: true })
  doneAt!: string | null;

  /** JSON of the run's own final figures, worked out once when it is done. Null while it is not done and until they are worked out. */
  @Column({ name: 'final_figures', type: 'text', nullable: true })
  finalFigures!: string | null;

  /** JSON `RunEta`: the run's own estimate, kept by the one that works it out when it can change. Null until then and once the run has ended. */
  @Column({ name: 'eta', type: 'text', nullable: true })
  eta!: string | null;

  /** When a person took the run over from `machine`. Null for a run nobody took over. */
  @Column({ name: 'owner_since', type: 'text', nullable: true })
  ownerSince!: string | null;

  @Column({ type: 'text', nullable: true })
  prompt!: string | null;

  @Column({ name: 'created_at' })
  createdAt!: string;

  @Column({ name: 'updated_at' })
  updatedAt!: string;

  @Column({ name: 'step_started_at', type: 'text', nullable: true })
  stepStartedAt!: string | null;

  /** The run this one is a subtask of. Null for a run that is not a subtask. */
  @Column({ name: 'parent_run_id', type: 'integer', nullable: true })
  parentRunId!: number | null;

  /** The task id inside the parent's `subtasks` document. */
  @Column({ name: 'task_id', type: 'text', nullable: true })
  taskId!: string | null;

  /** Who started the run: a login name, or `machine` for runs from before personal tokens. Null for an old run with no starter. */
  @Column({ name: 'started_by', type: 'text', nullable: true })
  startedBy!: string | null;

  /** The starter's agent lists as they were when the run started. Never in an HTTP run payload. Null means env. */
  @Column({ type: 'simple-json', nullable: true })
  agents!: StoredAgents | null;

  /** ISO time the run's plan became a split; set for every split plan by plan-improve, cleared when the improved plan does not split. Null for any other run. */
  @Column({ name: 'epic_at', type: 'text', nullable: true })
  epicAt!: string | null;

  /** A short title for the run, from research. Null until research stores one and for old rows. */
  @Column({ type: 'text', nullable: true })
  title!: string | null;

  /** The base tip each repository of the run stands on, by repository. Null for a run made before it was recorded. */
  @Column({ name: 'base_tips', type: 'simple-json', nullable: true })
  baseTips!: Record<string, string> | null;

  /** The state of each repository's main when the run started. Null for a run made before it was recorded. */
  @Column({ name: 'main_at_start', type: 'simple-json', nullable: true })
  mainAtStart!: MainAtStart[] | null;

  /** The backlog whose task this run is. Null for a run that is no backlog task. */
  @Column({ name: 'backlog_id', type: 'integer', nullable: true })
  backlogId!: number | null;

  /** The milestone the task belongs to. Null for a task without one and for any other run. */
  @Column({ name: 'milestone_id', type: 'integer', nullable: true })
  milestoneId!: number | null;

  /** The task's place among the tasks of its group. Null for a run that is no backlog task. */
  @Column({ type: 'integer', nullable: true })
  position!: number | null;

  /** The requirements the task covers, as a JSON list. */
  @Column({ type: 'text', default: '[]' })
  covers!: string;

  /** The requirements the task waits for, as a JSON list; the tasks it waits for are rows of `run_dependencies`. */
  @Column({ name: 'depends_refs', type: 'text', default: '[]' })
  dependsRefs!: string;

  /** The files the task names, as a JSON list. */
  @Column({ type: 'text', default: '[]' })
  files!: string;

  /** The proof the task names, as a JSON list. */
  @Column({ type: 'text', default: '[]' })
  proof!: string;

  @Column({ type: 'boolean', default: false })
  manual!: boolean;

  @Column({ name: 'fixes_main', type: 'text', nullable: true })
  fixesMain!: string | null;

  /** The repository whose checks the task tunes; null for any other task. */
  @Column({ name: 'tunes_checks', type: 'text', nullable: true })
  tunesChecks!: string | null;

  /** When the run reached done or failed. Null while it has not ended. */
  @Column({ name: 'ended_at', type: 'text', nullable: true })
  endedAt!: string | null;

  @Column({ name: 'made_by', type: 'text', nullable: true })
  madeBy!: string | null;

  @Column({ name: 'merge_ok', type: 'boolean', default: false })
  mergeOk!: boolean;

  @Column({ name: 'run_now', type: 'boolean', default: false })
  runNow!: boolean;

  /** The task's files as a JSON list of attachment references. */
  @Column({ type: 'text', default: '[]' })
  attachments!: string;

  /** The owner key that holds a backlog task's files for as long as the task lives. The start copies them into the run. */
  @Column({ name: 'attachments_owner', type: 'text', nullable: true })
  attachmentsOwner!: string | null;

  /** Moved by one on each change of the task by a person or the planner; a stale change is refused by it. */
  @Column({ name: 'task_revision', type: 'integer', default: 0 })
  taskRevision!: number;

  /** The settled status the backlog keeps for the task, `merged` or `skipped`. Null while the run's own state gives it. */
  @Column({ name: 'task_status', type: 'text', nullable: true })
  taskStatus!: string | null;

  /** What the backlog says about a started task. */
  @Column({ name: 'task_note', type: 'text', default: '' })
  taskNote!: string;

  /** The merged commit of each repository, as a JSON map. */
  @Column({ type: 'text', default: '{}' })
  merged!: string;

  /** When the retention pass removed the run's folder and heavy rows; null until then. */
  @Column({ name: 'files_removed_at', type: 'text', nullable: true })
  filesRemovedAt!: string | null;

  /** The failure of the last pass of a run that waits, as JSON; null when the last pass did not fail. */
  @Column({ name: 'last_pass_failure', type: 'text', nullable: true })
  lastPassFailure!: string | null;

  /** The id of the Replay command that last raised the generation. Null before any Replay. */
  @Column({ name: 'replay_command', type: 'text', nullable: true })
  replayCommand!: string | null;
}
