import type { FindOptionsSelect } from 'typeorm';
import type { RunEntity } from '../../entities';

/**
 * The columns of a task's run row that the code above `history/` reads: what `toTask` makes of it, the state of its
 * task, and the figures of the backlog page. The rest of the row (workspace, agents, base tips, owner and file state)
 * is no part of a backlog read.
 */
export const TASK_RUN_COLUMNS: FindOptionsSelect<RunEntity> = {
  id: true,
  key: true,
  backlogId: true,
  milestoneId: true,
  taskId: true,
  position: true,
  title: true,
  prompt: true,
  projects: true,
  covers: true,
  dependsRefs: true,
  files: true,
  proof: true,
  manual: true,
  fixesMain: true,
  tunesChecks: true,
  madeBy: true,
  mergeOk: true,
  runNow: true,
  attachments: true,
  attachmentsOwner: true,
  taskRevision: true,
  taskStatus: true,
  taskNote: true,
  merged: true,
  status: true,
  state: true,
  stateReason: true,
  mergeOutcome: true,
  currentStep: true,
  ownerSince: true,
  agentCalls: true,
  createdAt: true,
  updatedAt: true,
  doneAt: true,
  parentRunId: true,
  epicAt: true,
  stepStartedAt: true,
  eta: true,
  finalFigures: true,
  spentUsd: true,
  subtasksUsd: true,
  activeMs: true,
  returns: true,
};
