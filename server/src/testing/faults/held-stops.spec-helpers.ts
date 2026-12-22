import { mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import { RunQueriesService } from '../../api/run-queries/run-queries.service';
import type { PlanChatEntry } from '../../contract/backlog/plan-chat';
import { needsYou } from '../../contract/views/run-list';
import { DocumentRepository } from '../../history/documents/document.repository';
import { PlanChatStore } from '../../history/backlog/plan-chat.store';
import { RunRepository } from '../../history/runs/run.repository';
import { SubtaskPort } from '../../pipeline/subtasks/port';
import { planFields, withPlan } from '../../steps/plan/record';
import { checkDocker } from '../check-docker.spec-helpers';
import type { createFlowHarness } from '../flow-harness';
import { remember, git } from '../runs.spec-helpers';
import type { TestApp } from '../test-app';

type Flow = Awaited<ReturnType<typeof createFlowHarness>>;

/**
 * Whether the run of `key` reads 'needs you' on the run list. The list holds top-level runs only, so a part has no row
 * of its own and reads false here.
 */
export async function needsYouOf(app: TestApp, key: string): Promise<boolean> {
  const { runs } = await app.app.get(RunQueriesService).list({ part: 'active', q: '' });
  const row = runs.find((run) => run.key === key);
  return row ? needsYou(row) : false;
}

/** The stop entries of a plan chat, in the order they were written. */
export async function stopEntries(app: TestApp, chatKey: string): Promise<PlanChatEntry[]> {
  const { entries } = await app.app.get(PlanChatStore).read(chatKey);
  return entries.filter((entry) => entry.kind === 'stop');
}

/** What the holder of a run does when the drive of the run has ended: the run's wake-up, which writes its stop. */
export async function wakeHolder(app: TestApp, key: string): Promise<void> {
  await app.app.get(SubtaskPort).notifyParent(key);
  await app.settled();
}

/** The planner's answer that starts the held run again, after `reply`. */
export function resumeAct(reply: string): { block: { reply: string; resume: true } } {
  return { block: { reply, resume: true } };
}

/** The planner's answer that replays the held run from `step` with `instruction`. */
export function replayAct(
  step: string,
  instruction: string,
): { block: { reply: string; replay: { step: string; instruction: string } } } {
  return { block: { reply: `Replaying ${step}.`, replay: { step, instruction } } };
}

/** The planner's answer that skips the held part `taskId`. */
export function skipAct(taskId: string): { block: { reply: string; skip: string } } {
  return { block: { reply: `Skipping ${taskId}.`, skip: taskId } };
}

/** The planner's answer that passes the held run on to a person, with its reason. */
export function passOnAct(line: string): { block: { reply: string; passOn: string } } {
  return { block: { reply: line, passOn: line } };
}

const CHECK = 'npm test';
const CHECK_MANIFEST = JSON.stringify({
  version: 1,
  image: 'node:22-bookworm',
  setup: 'npm ci',
  cache: [],
  checks: [CHECK],
});

/** One of the four stops of a free run: how it is reached, the text its stop entry carries, and the flow it needs. */
export interface StopCause {
  name: string;
  text: string;
  options: Parameters<typeof createFlowHarness>[1];
  /** Fails the run's step by the real code, so the run ends failed with this cause. */
  reproduce(flow: Flow, key: string): Promise<void>;
}

export const CAUSES: StopCause[] = [
  {
    name: 'a plan that is not approved',
    text: 'plan is not approved',
    options: {},
    async reproduce(flow, key) {
      const runs = flow.app.app.get(RunRepository);
      const documents = flow.app.app.get(DocumentRepository);
      const run = await remember(runs, documents, key, 'implement', 'waiting');
      const body = (await documents.latestBody(key, 'requirements')) ?? '';
      await documents.putDocument(run, 'requirements', withPlan(body, planFields(['add the field'])));
      await flow.app.pipeline.step('implement', key);
    },
  },
  {
    name: 'a check that failed again on unchanged files',
    text: 'failed again on unchanged files',
    options: {
      realImplement: 'all',
      realSteps: ['checks'],
      repoFiles: { '.swarmloop.json': CHECK_MANIFEST },
      sandboxCalls: checkDocker((launch) => (launch.project?.shell === CHECK ? 1 : 0)).calls,
    },
    async reproduce(flow, key) {
      await remember(flow.app.app.get(RunRepository), flow.app.app.get(DocumentRepository), key, 'checks', 'waiting');
      await flow.app.pipeline.step('checks', key);
      await flow.app.pipeline.step('checks', key);
    },
  },
  {
    name: 'the same failed CI run in an automatic pass',
    text: 'pipeline already failed for this commit',
    options: { realHost: true },
    async reproduce(flow, key) {
      await flow.begin('pipeline');
      flow.host.ci.fail(git(flow.tree, ['rev-parse', 'HEAD']), 'FAIL unit\n');
      await flow.app.pipeline.step('pipeline', key, { auto: true, startBy: 'machine' });
      await flow.app.pipeline.step('pipeline', key, { auto: true, startBy: 'machine' });
    },
  },
  {
    name: 'a branch step refused by a dirty worktree',
    text: 'worktree is dirty',
    options: { realSteps: ['branch'] },
    async reproduce(flow, key) {
      await flow.begin('plan');
      git(flow.tree, ['switch', '-c', 'scratch']);
      mkdirSync(join(flow.tree, 'src'), { recursive: true });
      writeFileSync(join(flow.tree, 'src', 'stray.ts'), 'export const stray = 1;\n');
      await flow.app.pipeline.step('branch', key);
    },
  },
];
