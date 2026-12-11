import type { Logger } from '@nestjs/common';
import { TIMED_RETRY_CODES } from '../../contract/commands/run-actions';
import { isSubtask, isEpic } from '../../contract/steps/subtask';
import type { RunEntity } from '../../history/entities';
import type { DocumentRepository } from '../../history/documents/document.repository';
import type { RunRepository } from '../../history/runs/run.repository';
import { storedState } from '../../history/run-state';
import { blockedOnPerson, stepRuns } from '../../contract/states/waits';
import type { VisitRepository } from '../../history/visits/visit.repository';
import type { CommandService } from '../commands/command.service';
import type { StartGate } from '../commands/start-gate';
import { betweenPasses } from '../../steps/shared/epics/epic-between-passes';
import type { PartDelivery } from '../merges/part-delivery';
import type { Delivery } from '../../steps/shared/subtasks/subtask-ops';

/** The document of an epic that lists, one task key a line, the tasks its Stop stopped. Empty once a Resume used it. */
const EPIC_STOPPED_TASKS = 'epic_stopped_tasks';

/** A Stop reaches a task that runs, or that waits for a timed retry. Any other task stays as it is, so it is not recorded. */
function stopReaches(run: RunEntity): boolean {
  const { state, reason } = storedState(run);
  return stepRuns(state, reason) || (state === 'waiting' && TIMED_RETRY_CODES.includes(reason?.code ?? ''));
}

const keysOf = (body: string | null | undefined): string[] =>
  (body ?? '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

/** The wake-ups of a split parent and its subtasks: resumes, stops and removes. A resume goes through the start gate as the machine's. */
export class SubtaskWakes {
  constructor(
    private readonly runs: RunRepository,
    private readonly commands: CommandService,
    private readonly gate: StartGate,
    private readonly visits: VisitRepository,
    private readonly documents: DocumentRepository,
    private readonly logger: Logger,
    private readonly deliveries: PartDelivery,
  ) {}

  /**
   * The machine's resume of a task, sent through the part delivery: a resume refused as already running is stored on the
   * task and sent again by the epic's next pass. A task a person stopped stays stopped: the gate answers `stopped`.
   */
  async resume(run: RunEntity): Promise<Delivery> {
    const event = `subtasks-resume-${run.revision}`;
    const record = { type: 'resume', key: event, by: 'machine', level: null } as const;
    return this.deliveries.start(run, record, () => this.gate.resume(run, { by: 'machine', event, wait: true }));
  }

  /**
   * A person's Resume of a parent goes on with the tasks its Stop stopped, as that person's start. The event names the
   * task and the record of that Stop, so a later Stop is a new event. Without a record nothing is resumed.
   */
  async resumeStopped(parent: RunEntity): Promise<void> {
    const record = await this.documents.latestDocument(parent.key, EPIC_STOPPED_TASKS);
    const recorded = new Set(keysOf(record?.body));
    if (!record || recorded.size === 0) return;
    for (const child of await this.runs.children(parent)) {
      if (!recorded.has(child.key) || storedState(child).state !== 'stopped') continue;
      const event = `epic-resume-${child.key}-${record.id}`;
      const start = { type: 'resume', key: event, by: 'person', level: null } as const;
      await this.deliveries.start(child, start, () => this.gate.resume(child, { by: 'person', event, wait: true }));
    }
    await this.documents.putDocument(parent, EPIC_STOPPED_TASKS, '');
  }

  async stop(run: RunEntity, by?: string): Promise<void> {
    await this.commands.submit('stop', run.key, {}, { actor: by });
  }

  /**
   * Stops every subtask of the parent that is still going. The tasks it is about to stop are recorded first, with
   * those an earlier Stop recorded, so the person's Resume of the epic reaches exactly them.
   */
  async stopAll(parent: RunEntity, by?: string): Promise<void> {
    const children = (await this.runs.children(parent)).filter((child) => storedState(child).outcome !== 'skipped');
    const going = children.filter(stopReaches).map((child) => child.key);
    const known = keysOf((await this.documents.latestBody(parent.key, EPIC_STOPPED_TASKS)) ?? '');
    const keys = [...new Set([...known, ...going])];
    if (keys.length > known.length) await this.documents.putDocument(parent, EPIC_STOPPED_TASKS, keys.join('\n'));
    for (const child of children) await this.stop(child, by);
  }

  /** Stops every subtask of the parent and removes its run and worktrees. The subtasks of the tasks in `keep` stay as they are. */
  async removeAll(parent: RunEntity, keep: ReadonlySet<string> = new Set()): Promise<void> {
    for (const child of await this.runs.children(parent)) {
      if (child.taskId && keep.has(child.taskId)) continue;
      await this.commands.submit('remove', child.key, {});
    }
  }

  /** Sends the parent of a subtask a `resume`, so its next pass sees the subtask as it is now. */
  async notifyParent(key: string, idempotencyKey?: string): Promise<void> {
    try {
      const run = await this.runs.findRun(key);
      const parent = run && isSubtask(run) ? await this.runs.findById(run.parentRunId as number) : null;
      if (run && parent && this.passDue(parent)) {
        await this.resumeParent(parent, idempotencyKey ?? `subtask-${run.key}-${run.revision}`);
      }
    } catch (error) {
      this.logger.warn(`parent of ${key} was not told: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /** The key of the wake-up for a subtask that waits on a person or has failed and is about to leave that state; null for any other run. */
  async leavingKey(key: string): Promise<string | null> {
    const run = await this.runs.findRun(key);
    if (!run || !isSubtask(run)) return null;
    const { state, reason } = storedState(run);
    if (state !== 'failed' && !blockedOnPerson(state, reason)) return null;
    return `subtask-left-${run.key}-${(await this.visits.listStats(run.id)).length}`;
  }

  /** Sends `resume` to a parent that waits between passes. A pass that already runs, or is queued, is enough. */
  async resumeParent(parent: RunEntity, idempotencyKey: string): Promise<void> {
    await this.gate.resume(parent, { by: 'machine', event: idempotencyKey });
  }

  /** A split parent in implement with subtask runs: a pass that already runs, or is queued, is enough for a resume. */
  async hasPass(key: string): Promise<boolean> {
    const run = await this.runs.findRun(key);
    return !!run && isEpic(run) && run.currentStep === 'implement' && (await this.runs.children(run)).length > 0;
  }

  /** Between passes: the parent waits for its subtasks, or a blocked subtask stopped it. */
  passDue(parent: RunEntity): boolean {
    return betweenPasses(parent);
  }
}
