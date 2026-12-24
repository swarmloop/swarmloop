import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { REASON } from '../../contract/reasons/reason-words';
import { ENVIRONMENT_BUILD, type EnvironmentBuildFailure } from '../../contract/states/environment-build';
import { etaPhase } from '../../contract/views/eta';
import type { RunState, StateReason } from '../../contract/states/run-state';
import { heldByPlanner, waitsOnMerge } from '../../contract/states/waits';
import { settled } from '../../contract/steps/subtask';
import { BacklogRepository, type BacklogTaskRecord } from '../../history/backlog/backlog.repository';
import { DocumentRepository } from '../../history/documents/document.repository';
import { RunRepository } from '../../history/runs/run.repository';
import { storedState } from '../../history/run-state';
import { VisitRepository } from '../../history/visits/visit.repository';
import { PlanChatStore } from '../../history/backlog/plan-chat.store';
import { QuestionHolds } from '../../steps/shared/questions/question-holds';
import { RepositoryHost } from '../../steps/shared/git-work/repository-host';
import { StopFacts, stopEventOf } from '../planner/stops/stop-facts';
import { StopHolder } from '../planner/stops/stop-holder';
import { PassRuns, type PassRun } from './pass-runs';
import { backlogProgress } from './progress';
import { heldBack } from './scheduling/held-back';
import { readMains } from './main/readings';
import { backlogTasks, mayStart, type MainReading } from './scheduling/task-readiness';
import { isStarted } from './scheduling/task-rules';
import { taskRunState } from '../../steps/shared/subtasks/task-run-state';
import type { TaskRunState } from '../../contract/steps/subtask';

type Backlog = Awaited<ReturnType<BacklogRepository['listBacklogs']>>[number];
type Milestones = Awaited<ReturnType<BacklogRepository['milestones']>>;

/** Whether a run waits for someone to act on it: a person, or the planner that holds it (a failed run included). */
function waitsForSomeone(state: RunState, reason: StateReason | null | undefined): boolean {
  const phase = etaPhase(state, reason);
  return phase === 'person' || phase === 'held';
}

/**
 * Writes the events of the backlogs, each once per key: the ones the merge pass reports, and the ones one look at the tasks, the runs, the mains
 * and the requirements shows. A requirement's and a milestone's status change is written with its event in one transaction.
 */
@Injectable()
export class BacklogEvents {
  constructor(
    private readonly backlogs: BacklogRepository,
    private readonly runs: RunRepository,
    private readonly visits: VisitRepository,
    private readonly documents: DocumentRepository,
    private readonly host: RepositoryHost,
    private readonly chats: PlanChatStore,
    private readonly holds: QuestionHolds,
    private readonly stops: StopFacts,
    private readonly holder: StopHolder,
  ) {}

  taskMerged(backlogId: number, slug: string): Promise<boolean> {
    return this.backlogs.recordEvent(backlogId, `task-merged:${slug}`, 'task-merged', { slug });
  }

  mergeRefused(
    backlogId: number,
    facts: { task: string; repository: string; head: string; message: string },
  ): Promise<boolean> {
    const key = `merge-refused:${facts.task}:${facts.repository}:${facts.head}`;
    return this.backlogs.recordEvent(backlogId, key, 'merge-refused', facts);
  }

  rebaseRefused(backlogId: number, facts: { task: string; head: string; message: string }): Promise<boolean> {
    return this.backlogs.recordEvent(backlogId, `rebase-refused:${facts.task}:${facts.head}`, 'rebase-refused', facts);
  }

  /**
   * One look at every backlog, paused or not, and every task with a run key whatever its milestone. `mains` is the tick's cache of repository mains.
   * The runs of the tasks that are not settled, their parts and the milestones are read once for the look of a backlog, and each step shares them.
   */
  async observe(backlogs: Backlog[], mains: Map<string, MainReading>): Promise<void> {
    for (const backlog of backlogs) {
      const id = backlog.id as number;
      const records = await this.backlogs.tasks(id);
      const runs = await PassRuns.read(this.runs, records);
      const milestones = await this.backlogs.milestones(id);
      const active = new Set(
        milestones.filter((found) => found.status === 'active').map((found) => found.id as number),
      );
      const open = records.filter((task) => !settled(task));
      await this.observeRuns(id, records, runs, active);
      await this.observeChats(id, open);
      await this.observeMains(backlog, open, mains);
      await this.observeProgress(id, records, milestones);
      await this.observeFiles(id, open, active);
    }
  }

  private async observeRuns(
    backlogId: number,
    records: BacklogTaskRecord[],
    runs: PassRuns,
    active: Set<number>,
  ): Promise<void> {
    const open = records.flatMap((record) => {
      const run = settled(record) || record.runKey === null ? undefined : runs.runOf(record.runKey);
      return run ? [{ record, run }] : [];
    });
    const facts = new Map<string, TaskRunState>(open.map(({ run }) => [run.key, taskRunState(run)]));
    const tasks = backlogTasks(records, active, facts);
    for (const { record, run } of open) {
      await this.observeHeld(backlogId, record.slug, run, runs);
      await this.observeBroken(backlogId, record.slug, run, runs);
      await this.holdParts(run, runs);
      const { state, reason } = storedState(run);
      if (waitsForSomeone(state, reason)) {
        const key = `needs-person:${run.key}:${stopEventOf(run)}`;
        const facts = {
          slug: record.slug,
          runKey: run.key,
          state,
          reason: reason?.message ?? '',
          holds: heldBack(record.slug, tasks).join(', '),
        };
        // A key already told is skipped, and the end is read only for a new one, so a run that keeps waiting makes no git read on later ticks.
        if (await this.backlogs.hasEvent(backlogId, key)) continue;
        const end = await this.stops.of(run);
        await this.backlogs.recordEvent(backlogId, key, 'run-needs-person', { ...facts, ...end });
      } else if (waitsOnMerge(state, reason) && !(await this.documents.latestBody(run.key, 'merge_request'))) {
        await this.backlogs.recordEvent(backlogId, `no-request:${run.key}`, 'run-done-without-request', {
          slug: record.slug,
          runKey: run.key,
        });
      }
    }
  }

  /**
   * Holds the stop of every part below a task's run in the chat of its epic's planner. The holder writes each stop once
   * per event, so a stop the wake-up of the part already held adds nothing, and one it missed is held here.
   */
  private async holdParts(run: PassRun, runs: PassRuns): Promise<void> {
    for (const part of runs.partsOf(run)) {
      const { state, reason } = storedState(part);
      if (heldByPlanner(state, reason)) await this.holder.hold(part);
      await this.holdParts(part, runs);
    }
  }

  /** One event per question of the run, or of a run below it, that waits for the planner; the key names the run, its visit and the question. */
  private async observeHeld(backlogId: number, slug: string, run: PassRun, runs: PassRuns): Promise<void> {
    if (run.status === 'waiting') {
      const visit = (await this.visits.latestVisits([run.id])).get(run.id)?.id;
      for (const { id, label } of await this.holds.held(run)) {
        const hash = createHash('sha1').update(id).digest('hex').slice(0, 10);
        const key = `asks-planner:${run.key}:${visit ?? 'none'}:${hash}`;
        await this.backlogs.recordEvent(backlogId, key, 'run-asks-planner', {
          slug,
          runKey: run.key,
          questionId: id,
          question: label,
        });
      }
    }
    for (const part of runs.partsOf(run)) await this.observeHeld(backlogId, slug, part, runs);
  }

  /**
   * One event per environment content that does not build, from a run, or one below it, that waits on it: it names the
   * repository and the file that broke the build, so the planner adds the fix task first. The key names the content, so
   * a content already told adds nothing and a new one tells again.
   */
  private async observeBroken(backlogId: number, slug: string, run: PassRun, runs: PassRuns): Promise<void> {
    const { state, reason } = storedState(run);
    const body =
      state === 'waiting' && reason?.code === REASON.waitsForMain
        ? await this.documents.latestBody(run.key, ENVIRONMENT_BUILD)
        : null;
    if (body) {
      const broken = JSON.parse(body) as EnvironmentBuildFailure;
      const key = `environment-broken:${broken.repository}:${broken.content}`;
      const { repository, file } = broken;
      await this.backlogs.recordEvent(backlogId, key, 'environment-broken', {
        slug,
        runKey: run.key,
        repository,
        file,
      });
    }
    for (const part of runs.partsOf(run)) await this.observeBroken(backlogId, slug, part, runs);
  }

  /** A person's message to the planner of a run and the planner's reply are one event, once per reply, so every level above learns what was said below. */
  private async observeChats(backlogId: number, open: BacklogTaskRecord[]): Promise<void> {
    for (const record of open.filter((task) => task.runKey !== null)) {
      const runKey = record.runKey as string;
      let said: string[] = [];
      for (const entry of (await this.chats.read(runKey)).entries) {
        if (entry.kind === 'info') {
          // What was said to a subtask's planner and its reply: one event for the parent run.
          await this.backlogs.recordEvent(backlogId, `run-chat:${runKey}:${entry.key}`, 'run-chat', {
            slug: record.slug,
            runKey,
            message: entry.text,
            reply: entry.reply ?? '',
          });
          continue;
        }
        if (entry.kind !== undefined) continue;
        if (entry.role === 'person') {
          said.push(entry.text);
          continue;
        }
        await this.backlogs.recordEvent(backlogId, `run-chat:${runKey}:${entry.key}`, 'run-chat', {
          slug: record.slug,
          runKey,
          message: said.join('\n\n'),
          reply: entry.text,
        });
        said = [];
      }
    }
  }

  /**
   * A red main is told once per head; a green one only as the next green after a red. A main that is pending or could not be read says nothing.
   * Only the repositories of unsettled tasks of a backlog that is not paused are read, so a backlog with nothing to do makes no host call.
   */
  private async observeMains(backlog: Backlog, open: BacklogTaskRecord[], mains: Map<string, MainReading>) {
    const id = backlog.id as number;
    const touched = new Set(open.flatMap((task) => task.repositories));
    const repositories = backlog.paused ? [] : backlog.repositories.filter((repository) => touched.has(repository));
    await readMains(this.host, repositories, backlog.owner, mains);
    for (const repository of repositories) {
      const reading = mains.get(repository);
      if (reading?.state === 'red') {
        const head = reading.head ?? 'unknown';
        const tried = 'note' in reading ? reading.note : undefined;
        await this.backlogs.recordEvent(id, `main-red:${repository}:${head}`, 'main-red', {
          repository,
          head,
          ...(tried ? { tried } : {}),
        });
      } else if (reading?.state === 'green' && reading.head) {
        if ((await this.backlogs.latestMainEvent(id, repository)) !== 'main-red') continue;
        const head = reading.head;
        await this.backlogs.recordEvent(id, `main-green:${repository}:${head}`, 'main-green', { repository, head });
      }
    }
  }

  /**
   * One event asks the planner to name the files of every task that may start and names none. The key names the set of
   * tasks, so a pass that finds the same set adds nothing and a changed set asks again for the tasks that are left.
   */
  private async observeFiles(backlogId: number, open: BacklogTaskRecord[], active: Set<number>): Promise<void> {
    const bare = open
      .filter((task) => !isStarted(task) && task.files.length === 0 && mayStart(task, active))
      .map((task) => task.slug)
      .sort();
    if (bare.length === 0) return;
    await this.backlogs.recordEvent(backlogId, `tasks-need-files:${bare.join(',')}`, 'tasks-need-files', {
      tasks: bare.join(', '),
    });
  }

  private async observeProgress(
    backlogId: number,
    records: BacklogTaskRecord[],
    milestones: Milestones,
  ): Promise<void> {
    const requirements = await this.backlogs.requirements(backlogId);
    const progress = backlogProgress(requirements, milestones, records);
    if (progress.requirements.length === 0 && progress.milestones.length === 0) return;
    const numbers = new Map(milestones.map((milestone) => [milestone.id, milestone.number]));
    await this.backlogs.transaction(async (writers) => {
      for (const requirement of requirements.filter((found) => progress.requirements.includes(found.ref))) {
        await writers.saveRequirement({ ...requirement, status: 'closed' });
        await writers.recordEvent(backlogId, `requirement-ready:${requirement.ref}`, 'requirement-ready', {
          ref: requirement.ref,
          milestone: String(numbers.get(requirement.milestoneId)),
        });
      }
      for (const number of progress.milestones) {
        await writers.recordEvent(backlogId, `milestone-ready:${number}`, 'milestone-ready', {
          milestone: String(number),
        });
      }
    });
  }
}
