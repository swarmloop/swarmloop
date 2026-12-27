import { Injectable } from '@nestjs/common';
import { REASON } from '../../contract/reasons/reason-words';
import type { BacklogEventKind } from '../../contract/backlog/backlog';
import { ENVIRONMENT_BUILD, type EnvironmentBuildFailure } from '../../contract/states/environment-build';
import { heldByPlanner } from '../../contract/states/waits';
import type { TaskRunState } from '../../contract/steps/subtask';
import { BacklogRepository } from '../../history/backlog/backlog.repository';
import type { Facts } from '../../history/backlog/writers';
import { MERGE_REQUEST } from '../../history/documents/merge-request-blocks';
import { storedState } from '../../history/run-state';
import { VisitRepository } from '../../history/visits/visit.repository';
import { PlanChatStore } from '../../history/backlog/plan-chat.store';
import { QuestionHolds } from '../../steps/shared/questions/question-holds';
import { RepositoryHost } from '../../steps/shared/git-work/repository-host';
import { taskRunState } from '../../steps/shared/subtasks/task-run-state';
import { StopFacts } from '../planner/stops/stop-facts';
import { StopHolder } from '../planner/stops/stop-holder';
import { backlogProgress } from './progress';
import {
  ObserveReads,
  askedKey,
  bareTasks,
  chatEvents,
  filesKey,
  mainKeys,
  partEvent,
  runEvent,
  type Look,
} from './observe-reads';
import { heldBack } from './scheduling/held-back';
import { backlogTasks, mainPasses, type MainReading } from './scheduling/task-readiness';
import type { PassRun, PassRuns } from './scheduling/tick/pass-runs';
import type { PassState } from './scheduling/tick/pass-state';

/**
 * Writes the events of the backlogs, each once per key: the ones the merge pass reports, and the ones one look at the tasks, the runs, the mains
 * and the requirements shows. A requirement's and a milestone's status change is written with its event in one transaction.
 */
@Injectable()
export class BacklogEvents {
  constructor(
    private readonly backlogs: BacklogRepository,
    private readonly visits: VisitRepository,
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
   * The tasks, the runs of the tasks that are not settled, their parts, the milestones and the documents come from the
   * pass state; the other reads of the look are made once for all backlogs, and a key already stored is skipped.
   */
  async observe(state: PassState, mains: Map<string, MainReading>): Promise<void> {
    const reads = await ObserveReads.read(
      { backlogs: this.backlogs, chats: this.chats, visits: this.visits, host: this.host, holds: this.holds },
      state,
      mains,
    );
    for (const look of reads.looks) {
      const id = look.backlog.id as number;
      await this.observeRuns(id, look, state, reads);
      await this.observeChats(id, look, reads);
      await this.observeMains(id, look, mains, reads);
      await this.observeProgress(id, look, reads, mains);
      await this.observeFiles(id, look, reads);
    }
  }

  /** Writes the event once per key; a key the look found stored costs no read. */
  private async record(
    reads: ObserveReads,
    backlogId: number,
    key: string,
    kind: BacklogEventKind,
    facts: Facts,
  ): Promise<void> {
    if (!reads.isKnown(backlogId, key)) await this.backlogs.recordEvent(backlogId, key, kind, facts);
  }

  private async observeRuns(backlogId: number, look: Look, state: PassState, reads: ObserveReads): Promise<void> {
    const facts = new Map<string, TaskRunState>(look.started.map(({ run }) => [run.key, taskRunState(run)]));
    const tasks = backlogTasks(look.records, look.active, facts);
    for (const { record, run } of look.started) {
      await this.observeHeld(backlogId, record.slug, run, look.runs, reads, state);
      await this.observeBroken(backlogId, record.slug, run, look.runs, state);
      await this.holdParts(run, look.runs);
      const event = runEvent(run, Boolean(state.bodyOf(run.key, MERGE_REQUEST)));
      if (event?.kind === 'needs-person') await this.tellPerson(backlogId, record.slug, run, event.key, reads, tasks);
      else if (event?.kind === 'no-request') {
        await this.record(reads, backlogId, event.key, 'run-done-without-request', {
          slug: record.slug,
          runKey: run.key,
        });
      }
      await this.tellParts(backlogId, record.slug, run, look.runs, reads, tasks);
    }
  }

  /** A key already told is skipped, and the end is read only for a new one, so a run that keeps waiting makes no git read on later ticks. */
  private async tellPerson(
    backlogId: number,
    slug: string,
    run: PassRun,
    key: string,
    reads: ObserveReads,
    tasks: ReturnType<typeof backlogTasks>,
  ): Promise<void> {
    if (reads.isKnown(backlogId, key)) return;
    const { state, reason } = storedState(run);
    const end = await this.stops.of(run);
    await this.backlogs.recordEvent(backlogId, key, 'run-needs-person', {
      slug,
      runKey: run.key,
      state,
      reason: reason?.message ?? '',
      holds: heldBack(slug, tasks).join(', '),
      ...end,
    });
  }

  /** A part's question that reached the person holds only the part, so the part that waits for the person tells them. */
  private async tellParts(
    backlogId: number,
    slug: string,
    run: PassRun,
    runs: PassRuns,
    reads: ObserveReads,
    tasks: ReturnType<typeof backlogTasks>,
  ): Promise<void> {
    for (const part of runs.partsOf(run)) {
      const event = partEvent(part);
      if (event) await this.tellPerson(backlogId, slug, part, event.key, reads, tasks);
      await this.tellParts(backlogId, slug, part, runs, reads, tasks);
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
  private async observeHeld(
    backlogId: number,
    slug: string,
    run: PassRun,
    runs: PassRuns,
    reads: ObserveReads,
    state: PassState,
  ): Promise<void> {
    if (run.status === 'waiting' && state.mayHold(run)) {
      const visit = reads.visitOf(run.id);
      for (const { id, label } of reads.heldOf(run.id)) {
        await this.record(reads, backlogId, askedKey(run.key, visit, id), 'run-asks-planner', {
          slug,
          runKey: run.key,
          questionId: id,
          question: label,
        });
      }
    }
    for (const part of runs.partsOf(run)) await this.observeHeld(backlogId, slug, part, runs, reads, state);
  }

  /**
   * One event per environment content that does not build, from a run, or one below it, that waits on it: it names the
   * repository and the file that broke the build, so the planner adds the fix task first. The key names the content, so
   * a content already told adds nothing and a new one tells again.
   */
  private async observeBroken(
    backlogId: number,
    slug: string,
    run: PassRun,
    runs: PassRuns,
    state: PassState,
  ): Promise<void> {
    const { state: runState, reason } = storedState(run);
    const body =
      runState === 'waiting' && reason?.code === REASON.waitsForMain ? state.bodyOf(run.key, ENVIRONMENT_BUILD) : null;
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
    for (const part of runs.partsOf(run)) await this.observeBroken(backlogId, slug, part, runs, state);
  }

  private async observeChats(backlogId: number, look: Look, reads: ObserveReads): Promise<void> {
    for (const { record, run } of look.started) {
      for (const event of chatEvents(record.slug, run.key, reads.chatOf(run.key))) {
        await this.record(reads, backlogId, event.key, 'run-chat', event.facts);
      }
    }
  }

  /**
   * A red main is told once per head; a green one only as the next green after a red. A main that is pending or could not be read says nothing.
   * Only the repositories `look.repositories` names are read, as `observe-reads` `mainRepositories` decides, so a backlog with nothing to do makes no host call.
   */
  private async observeMains(
    backlogId: number,
    look: Look,
    mains: Map<string, MainReading>,
    reads: ObserveReads,
  ): Promise<void> {
    for (const repository of look.repositories) {
      const reading = mains.get(repository);
      const { red, green } = mainKeys(repository, reading);
      if (reading?.state === 'red' && red) {
        const head = reading.head ?? 'unknown';
        const tried = 'note' in reading ? reading.note : undefined;
        await this.record(reads, backlogId, red, 'main-red', { repository, head, ...(tried ? { tried } : {}) });
      } else if (reading?.state === 'green' && reading.head && green) {
        if (reads.latestMain(backlogId, repository) !== 'main-red') continue;
        await this.record(reads, backlogId, green, 'main-green', { repository, head: reading.head });
      }
    }
  }

  /**
   * One event asks the planner to name the files of every task that may start and names none. The key names the set of
   * tasks, so a pass that finds the same set adds nothing and a changed set asks again for the tasks that are left.
   */
  private async observeFiles(backlogId: number, look: Look, reads: ObserveReads): Promise<void> {
    const bare = bareTasks(look.open, look.active);
    if (bare.length === 0) return;
    await this.record(reads, backlogId, filesKey(bare), 'tasks-need-files', { tasks: bare.join(', ') });
  }

  /**
   * A requirement closes with its merge; a milestone is raised once its work is done and the mains of its merged tasks pass.
   * A repository the backlog holds passes only when the look reads it and its main passes, so a paused backlog's milestone waits.
   * A repository the backlog does not hold has no main the pass reads, so it does not hold the milestone.
   */
  private async observeProgress(
    backlogId: number,
    look: Look,
    reads: ObserveReads,
    mains: Map<string, MainReading>,
  ): Promise<void> {
    const requirements = reads.requirementsOf(backlogId);
    const passes = (repository: string) =>
      !look.backlog.repositories.includes(repository) ||
      (look.repositories.includes(repository) && mainPasses(mains.get(repository)));
    const progress = backlogProgress(requirements, look.milestones, look.records, passes);
    if (progress.requirements.length === 0 && progress.milestones.length === 0) return;
    const numbers = new Map(look.milestones.map((milestone) => [milestone.id, milestone.number]));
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
