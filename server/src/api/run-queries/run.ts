import { agentFor, roleOf } from '../../config/agents/agents';
import { NotFoundException } from '@nestjs/common';
import type { SwarmloopEnv } from '../../config/env/env';
import type { FlowItem, FlowView, StepView } from '../../contract/api';
import { pipelineStepOf } from '../../contract/steps/steps';
import type { CommandRepository } from '../../history/commands/command.repository';
import type { RunEntity } from '../../history/entities';
import type { StepEventLog } from '../../history/documents/step-event.log';
import type { StepRegistry } from '../../steps/step.registry';
import type { RunRepository } from '../../history/runs/run.repository';
import type { ListedRun, RunRow } from '../../history/runs/reads/listed-runs';
import type { LiveFacts } from '../../history/run-state';
import { resumeState, stateView } from '../run-view/flow/waiting';
import { mergeView } from '../run-view/status';

export async function requireRun(runs: RunRepository, key: string): Promise<RunEntity> {
  const run = await runs.findRun(key);
  if (!run) {
    throw new NotFoundException(`${key} is missing`);
  }
  return run;
}

/** The run without its prompt and with its brief head, for a read that does not show or use the brief. */
export async function requireListedRun(runs: RunRepository, key: string): Promise<ListedRun> {
  const [run] = await runs.listedRuns({ key });
  if (!run) {
    throw new NotFoundException(`${key} is missing`);
  }
  return run;
}

/** The routes' query schemas proved the shape of a count, so a present value is a whole number. */
function count(value: string | undefined): number | undefined {
  return value === undefined ? undefined : Number(value);
}

/** The paging of the events route, from its query strings. */
export function eventPaging(query: { step?: string; after?: string; limit?: string }): {
  step?: string;
  after?: number;
  limit?: number;
} {
  return { step: query.step, after: count(query.after), limit: count(query.limit) };
}

/** The `before`, `after` and `limit` of the transcript route: seqs and a page size, each a count. */
export function rawPaging(query: { before?: string; after?: string; limit?: string }): {
  before?: number;
  after?: number;
  limit?: number;
} {
  return {
    before: count(query.before),
    after: count(query.after),
    limit: count(query.limit),
  };
}

/** The `before` and `size` of the log route: `size` bytes ending at the byte offset `before`, or at the end of the file. */
export function logPaging(query: { before?: string; size?: string }): { before?: number; size?: number } {
  return { before: count(query.before), size: count(query.size) };
}

/** Whether the retention pass removed the run's files: its full transcripts and its CPU and memory samples. */
function filesRemoved(run: RunEntity): boolean {
  return run.filesRemovedAt !== null;
}

/** What a step is, and how far the events of the run go. A reviewer is a part of `code-review`; `done` has no entry. */
export async function stepMeta(
  registry: StepRegistry,
  log: StepEventLog,
  env: SwarmloopEnv,
  run: RunEntity,
  name: string,
): Promise<Pick<StepView, 'descriptor' | 'eventsCursor' | 'filesRemoved'>> {
  const step = pipelineStepOf(name);
  const found = registry.describe(env).find((entry) => entry.name === step);
  return {
    descriptor: found
      ? {
          name: found.name,
          kind: found.kind,
          agent: found.agent && { ...found.agent, ...agentFor(env, run, step), ...roleOf(run, name) },
          reviewers: found.reviewers?.map((reviewer) => ({
            ...reviewer,
            model: agentFor(env, run, `code-review-${reviewer.name}`)?.model ?? reviewer.model,
          })),
        }
      : { name: step, kind: 'server' },
    eventsCursor: await log.lastSeq(run.id),
    filesRemoved: filesRemoved(run),
  };
}

/** The resume answer, the honest state and what the server allows in it, with the revision they were read at. */
export async function runState(
  commands: Pick<CommandRepository, 'pending'>,
  run: RunRow,
  open: FlowItem[],
  parkedConflict: boolean,
  leaving: LiveFacts['leaving'],
): Promise<Pick<FlowView, 'resume' | 'state' | 'stateReason' | 'outcome' | 'merge' | 'actions' | 'revision'>> {
  const pending = await commands.pending(run.id);
  const stored = { parkedConflict };
  const { state, reason, outcome, actions } = stateView(
    run,
    {
      stopping: pending.some((command) => command.type === 'stop'),
      queued: pending.some((command) => command.type !== 'stop'),
      leaving,
    },
    stored,
  );
  return {
    resume: resumeState(run, open, stored, { leaving }),
    state,
    stateReason: reason,
    outcome,
    ...mergeView(run),
    actions,
    revision: run.revision,
  };
}
