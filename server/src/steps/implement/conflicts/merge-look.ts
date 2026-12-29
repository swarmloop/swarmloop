import type { RunEntity } from '../../../history/entities';
import type { AppConfig } from '../../../config/env/env';
import { hasStarted, type Subtask } from '../../../contract/steps/subtask';
import {
  starterAnswerWithoutEscalate,
  type StarterAnswerResult,
} from '../../../agent-result/definitions/starter/answer';
import { implementStart } from '../../shared/prompts/look-start';
import type { MergeMarks } from '../../shared/publishing/merge-marks';
import type { PlanConversation } from '../../shared/planning/plan-conversation';
import type { TaskLimits } from '../../plan/tasks';
import { StartRefused } from '../../shared/agent-start/start-refused';
import { mergedOf } from '../../shared/subtasks/subtask-status';
import type { SubtaskOps } from '../../shared/subtasks/subtask-ops';
import type { StepContext } from '../../step-core';
import type { InputReader } from '../../contract/input-reader';
import { ARTIFACTS } from '../../contract/artifacts';
import { mergeLookPrompt } from './merge-look.prompts';
import type { RepositoryDocs } from '../../shared/subtasks/repository-docs';
import { applyStarterAnswer, type StarterState } from '../asking/starter-actions';
import type { EpicPlan } from '../asking/epic-plan';
import type { RepositoryAccess } from '../../shared/git-work/repository-access';
import { answerReadOnlyErrors } from '../../shared/planning/answer-checks/plan-errors';

/** One look at a merged task, as `merge_look` stores it. */
interface Look {
  task: string;
  marks: string[];
  at: string;
}

/**
 * What the look leaves of a pass: the contract, tasks, requirements and kept capabilities as they are now, and the new `merge_look` value, or null when no look was made.
 * When the door refused a visit, the pass stopped there: `refused` says why, and the refused task has no look yet.
 */
interface LookPass extends Pick<EpicPlan, 'requirements' | 'keep'> {
  contract: string;
  tasks: Subtask[];
  looks: string | null;
  refused?: StartRefused;
}

/** The part of a look's state that one visit changes: a visit that drops a task spends its id for the visits after it. */
type LookState = Pick<LookPass, 'contract' | 'tasks' | 'requirements' | 'keep'> & Pick<StarterState, 'spent'>;

/** What the look reads and asks through. */
interface MergeLookDeps {
  subtasks: SubtaskOps;
  reader: InputReader;
  marks: MergeMarks;
  docs: RepositoryDocs;
  /** The one reader of the run's repository access, for the read-only names the answer may not change. */
  access: RepositoryAccess;
  config: AppConfig;
  conversation?: PlanConversation;
}

/**
 * The planner's answer is refused when it waits for something, or when its actions are refused as an answer to a subtask is,
 * or when they change the files of a read-only repository.
 */
function lookErrors(
  state: StarterState,
  answer: StarterAnswerResult,
  at: string,
  source: string,
  readOnly: string[],
): string[] {
  const wait = answer.waitFor?.length ? ['waitFor: the merged task waits for nothing'] : [];
  return [...wait, ...applyStarterAnswer(state, answer, at, source).errors, ...answerReadOnlyErrors(answer, readOnly)];
}

/**
 * The parent's look at the tasks that merged. For each merged task with no look yet, the server marks what differs
 * from its plan; the parent's planner is asked in its own chat when there is a mark or the setting says every merge,
 * and its actions change the tasks that have not started. The look is recorded per task, so a replay does not visit twice.
 */
export class MergeLook {
  constructor(private readonly deps: MergeLookDeps) {}

  /** True when a merged task has no look yet, so a pass has to run. */
  async pending(parent: RunEntity, tasks: Subtask[]): Promise<boolean> {
    return this.unlooked(tasks, await this.stored(parent.key)).length > 0;
  }

  async run(
    ctx: StepContext,
    tasks: Subtask[],
    contract: string,
    plan: EpicPlan & { spent: readonly string[] },
  ): Promise<LookPass> {
    const { run, startedAt } = ctx.opened;
    const stored = await this.stored(run.key);
    const due = this.unlooked(tasks, stored);
    const { requirements, keep } = plan;
    if (due.length === 0) return { contract, tasks, requirements, keep, looks: null };
    const looks = [...stored];
    const docs = await this.deps.docs.ofRun(run.key);
    const readOnly = await this.deps.access.readOnlyAmong(run, [...docs.keys()]);
    const found = await Promise.all(
      due.map(async (task) => ({ task, child: await this.deps.subtasks.find(run, task.id) })),
    );
    const names = await this.deps.docs.namesOfRuns(found.flatMap(({ child }) => (child ? [child.key] : [])));
    let current: LookState = { contract, tasks, requirements, keep, spent: plan.spent };
    let limits: TaskLimits | undefined;
    for (const { task, child } of found) {
      const marks = child ? await this.deps.marks.subtaskMarks(child.key, task, names.get(child.key) ?? []) : [];
      if (marks.length > 0 || this.deps.config.env.EPIC_REPLAN_EVERY_MERGE) {
        const state = { ...current, mechanisms: plan.mechanisms, asker: task.id, docs };
        limits ??= await this.deps.conversation?.limits(run);
        const visited = await this.visit(ctx, { task, child, marks, limits, readOnly }, state);
        if (visited instanceof StartRefused) {
          return { ...current, looks: looks.length > stored.length ? JSON.stringify(looks) : null, refused: visited };
        }
        current = visited ?? current;
      }
      looks.push({ task: task.id, marks, at: startedAt });
    }
    return { ...current, looks: JSON.stringify(looks) };
  }

  private async stored(key: string): Promise<Look[]> {
    return JSON.parse((await this.deps.reader.reread(key, ARTIFACTS.mergeLook)) || '[]') as Look[];
  }

  private unlooked(tasks: Subtask[], stored: Look[]): Subtask[] {
    return tasks.filter((task) => task.status === 'merged' && !stored.some((look) => look.task === task.id));
  }

  /** One visit of the parent's planner for a merged task. Null, with nothing changed, when it gave no usable answer; the refusal when the door did not start it. */
  private async visit(
    ctx: StepContext,
    merged: { task: Subtask; child: RunEntity | null; marks: string[]; limits?: TaskLimits; readOnly: string[] },
    state: StarterState,
  ): Promise<LookState | StartRefused | null> {
    const { conversation, subtasks } = this.deps;
    const { run, startedAt } = ctx.opened;
    const { task, child, marks, limits, readOnly } = merged;
    if (!conversation) return null;
    const source = `Task ${task.id} merged`;
    const summary = child ? await subtasks.mergeSummary(child) : '';
    const commits = Object.entries((child && mergedOf(child)) ?? {})
      .filter(([, sha]) => sha)
      .map(([repo, sha]) => `${repo}=${sha}`);
    const notStarted = state.tasks.filter((item) => !hasStarted(item));
    const turn = { id: `merge-look-${task.id}`, at: startedAt, text: marks.join('\n') };
    const visit = await conversation.ordered(run.key, turn, () =>
      conversation.visit(
        ctx.opened,
        (received) => mergeLookPrompt({ task, summary, marks }, state.contract, notStarted, received),
        starterAnswerWithoutEscalate,
        (value) => lookErrors(state, value as StarterAnswerResult, startedAt, source, readOnly),
        [task.id, task.title, ...commits, summary, ...marks],
        implementStart(ctx.options),
        false,
        'merge-look',
        limits,
      ),
    );
    if (!visit) return null;
    if ('refused' in visit) return visit.refused;
    const applied = applyStarterAnswer(state, visit.value as StarterAnswerResult, startedAt, source);
    await subtasks.recordRevisions(run, applied.changes, startedAt);
    const { contract, tasks, requirements, keep, spent } = applied;
    return { contract, tasks, requirements, keep, spent };
  }
}
