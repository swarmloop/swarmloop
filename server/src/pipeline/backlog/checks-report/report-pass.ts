import { Injectable } from '@nestjs/common';
import { settled } from '../../../contract/steps/subtask';
import { Clock } from '../../../core/clock';
import { median } from '../../../eta/median';
import { BacklogRepository } from '../../../history/backlog/backlog.repository';
import { ChecksBaselineRepository } from '../../../history/checks-figures/checks-baseline.repository';
import { ChecksReportInputs } from '../../../history/checks-figures/report-inputs';
import { ChecksReportBuilder } from './report-builder';

type Backlog = Awaited<ReturnType<BacklogRepository['listBacklogs']>>[number];

/** The finished runs the slower trigger looks at, and the window of the report it sends. */
const SLOWER_RUNS = 20;

/**
 * Sends the checks report of each repository of each backlog to the planner, as one `checks-report` event.
 * The slower trigger is the one this pass has today: from 20 finished runs on, when the median minutes of checks and
 * CI over the last 20 are at least twice the lowest since the last tuning task merged, once per slowdown.
 * The key of each trigger names its event, so each fires once. A backlog that is paused, a repository whose tuning
 * task is not settled and a repository with fewer than 20 finished runs get nothing.
 */
@Injectable()
export class ChecksReportPass {
  constructor(
    private readonly backlogs: BacklogRepository,
    private readonly inputs: ChecksReportInputs,
    private readonly baselines: ChecksBaselineRepository,
    private readonly builder: ChecksReportBuilder,
    private readonly clock: Clock,
  ) {}

  async run(backlogs: Backlog[]): Promise<void> {
    for (const backlog of backlogs) {
      if (backlog.paused) continue;
      const id = backlog.id as number;
      const tasks = await this.backlogs.tasks(id);
      for (const repository of backlog.repositories) {
        if (tasks.some((task) => task.tunesChecks === repository && !settled(task))) continue;
        await this.slower(id, repository);
      }
    }
  }

  private async slower(backlogId: number, repository: string): Promise<void> {
    const runs = await this.inputs.finishedRuns(repository, SLOWER_RUNS);
    if (runs.length < SLOWER_RUNS) return;
    const baseline = await this.baselines.read(backlogId, repository);
    const newest = runs[0].key;
    if (newest === baseline?.lastRunKey) return;
    // lowest_ms is an integer column, and the median of an even count is a half.
    const typical = Math.round(median(runs.map((run) => run.checksMs + run.ciMs)) ?? 0);
    const now = this.clock.iso();
    const merged = await this.inputs.tuningMergedBetween(backlogId, repository, '', now);
    const reset = merged !== (baseline?.sinceTask ?? null);
    const lowest = reset ? null : (baseline?.lowestMs ?? null);
    let slowerKey = reset ? null : (baseline?.slowerKey ?? null);
    if (lowest !== null && slowerKey === null && typical >= 2 * lowest) {
      slowerKey = `checks-report:${repository}:slower:${newest}`;
      await this.send(backlogId, repository, slowerKey);
    }
    // The event is recorded before the baseline, so a tick that fails tries again under the same key.
    await this.baselines.save({
      backlogId,
      repository,
      lowestMs: lowest === null ? typical : Math.min(lowest, typical),
      sinceTask: merged,
      lastRunKey: newest,
      slowerKey,
      updatedAt: now,
    });
  }

  private async send(backlogId: number, repository: string, key: string): Promise<void> {
    await this.builder.build(backlogId, repository, key);
    await this.backlogs.recordEvent(backlogId, key, 'checks-report', { repository, report: key });
  }
}
