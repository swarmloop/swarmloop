import { Injectable } from '@nestjs/common';
import { BacklogRepository } from '../../../history/backlog/backlog.repository';
import type { RunEntity } from '../../../history/entities';
import { FlakyTestRepository } from '../../../history/stats/flaky-test.repository';
import type { CodeHost } from '../../../integrations/code-host/code-host';
import type { StepContext } from '../../step-core';
import { ARTIFACTS } from '../../contract/artifacts';
import { parseMergeRequestSummaries, parseMergeRequests, renderMergeRequest } from '../../merge-request/record';

/** A test that failed and then passed on the same code. */
export interface FlakyFinding {
  project: string;
  test: string;
  ref: string;
  seed: string;
  failedLog: string;
  passedLog: string;
}

/** The tests the run's flaky document already names. */
export async function knownFlaky(ctx: StepContext): Promise<string[]> {
  return ((await ctx.reread(ARTIFACTS.flaky)) ?? '')
    .split('\n')
    .filter((line) => line.startsWith('flaky: '))
    .map((line) => line.slice('flaky: '.length).trim());
}

async function updateMergeRequests(ctx: StepContext, hostFor: () => Promise<CodeHost>, tests: string[]): Promise<void> {
  const body = await ctx.reread(ARTIFACTS.mergeRequest);
  if (!body) {
    return;
  }
  const host = await hostFor();
  const summaries = parseMergeRequestSummaries(body);
  const lines = tests.map((test) => `flaky: ${test}`).join('\n');
  const updated = parseMergeRequests(body).map((record, index) => ({
    ...record,
    summary: summaries[index] ? `${summaries[index]}\n\n${lines}` : lines,
  }));
  // The host description is replaced whole, so a record with no stored prose is not sent: it would lose the real text.
  for (const record of updated.filter((_, index) => summaries[index])) {
    ctx.calls.push(...(await host.updateMergeRequest(record.project, record.iid, record.summary)).httpCalls);
  }
  await ctx.write(ARTIFACTS.mergeRequest, renderMergeRequest(updated));
}

/**
 * The one flaky recorder: each new finding is stored, shown on the run and in the merge request, and, for a run of a
 * backlog, sent to the backlog as one event that names the finding; the logs stay in `flaky_tests`. A flaky finding never stops the run: the check passed.
 */
@Injectable()
export class FlakyRecorder {
  constructor(
    private readonly flaky: FlakyTestRepository,
    private readonly backlogs: BacklogRepository,
  ) {}

  async record(ctx: StepContext, found: FlakyFinding[], hostFor: () => Promise<CodeHost>): Promise<void> {
    const known = await knownFlaky(ctx);
    const fresh: FlakyFinding[] = [];
    for (const finding of found) {
      if (![...known, ...fresh.map((entry) => entry.test)].includes(finding.test)) {
        fresh.push(finding);
      }
    }
    if (fresh.length === 0) {
      return;
    }
    const { run } = ctx.opened;
    for (const finding of fresh) {
      await this.flaky.record({ runId: run.key, ...finding, createdAt: ctx.clock.iso() });
    }
    // Sent before anything that talks to the host: a host outage then cannot lose the event, and the key ignores a second send.
    await this.sendToBacklog(run, fresh);
    const tests = [...known, ...fresh.map((entry) => entry.test)];
    await ctx.write(ARTIFACTS.flaky, tests.map((test) => `flaky: ${test}`).join('\n'));
    await updateMergeRequests(ctx, hostFor, tests);
  }

  /** A run of a backlog (its own task or its epic's) tells the backlog's planner; a run with no backlog only shows the finding. */
  private async sendToBacklog(run: RunEntity, fresh: FlakyFinding[]): Promise<void> {
    const task = await this.backlogs.findTaskOfRun(run);
    if (!task) {
      return;
    }
    for (const { project, test } of fresh) {
      await this.backlogs.recordEvent(task.backlogId, `flaky-check:${run.key}:${project}:${test}`, 'flaky-check', {
        project,
        check: test,
        runKey: run.key,
        fixesFlaky: `${project}: ${test}`,
      });
    }
  }
}
