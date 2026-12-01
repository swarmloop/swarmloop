import { baseBranch } from '../../../git/base-ref';
import { ERROR_CODES } from '../../../contract/reasons/error-codes';
import type { FlakyTestRepository } from '../../../history/stats/flaky-test.repository';
import type { CodeHost } from '../../../integrations/code-host/code-host';
import type { StepContext } from '../../step-core';
import type { OpenedStep } from '../../step-run';
import type { StepResult } from '../../contract/step-contract';
import { ARTIFACTS } from '../../contract/artifacts';
import { parseMergeRequestSummaries, parseMergeRequests, renderMergeRequest } from '../../merge-request/record';
import { stopEnd } from '../../pipeline/report/result';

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

/** The ref a flaky record on the main line is compared with: the merge request target. */
export function mainRef(prompt: string | null | undefined): string {
  return baseBranch(prompt) ?? 'main';
}

/** The end of a step that meets a test that already failed and passed on the same code twice. */
export function flakyBlock(opened: OpenedStep, test: string): StepResult {
  const body = `${ERROR_CODES.TEST_FLAKY}: ${test} failed and passed on the same code twice; fix the race, not the test\n`;
  return stopEnd(`${opened.startedAt} ${body.trim()}`, ERROR_CODES.TEST_FLAKY, body);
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
 * The one flaky recorder: each new finding is stored, shown on the run and in the merge request,
 * and the run stops when its test already blocks. Returns null when the run goes on.
 */
export async function recordFlaky(
  deps: { flaky: FlakyTestRepository },
  ctx: StepContext,
  found: FlakyFinding[],
  hostFor: () => Promise<CodeHost>,
): Promise<StepResult | null> {
  const known = await knownFlaky(ctx);
  const fresh: FlakyFinding[] = [];
  for (const finding of found) {
    if (![...known, ...fresh.map((entry) => entry.test)].includes(finding.test)) {
      fresh.push(finding);
    }
  }
  if (fresh.length === 0) {
    return null;
  }
  for (const finding of fresh) {
    await deps.flaky.record({ runId: ctx.opened.run.key, ...finding, createdAt: ctx.clock.iso() });
  }
  const tests = [...known, ...fresh.map((entry) => entry.test)];
  await ctx.write(ARTIFACTS.flaky, tests.map((test) => `flaky: ${test}`).join('\n'));
  await updateMergeRequests(ctx, hostFor, tests);
  for (const { project, test } of fresh) {
    if (await deps.flaky.blocks(project, test, mainRef(ctx.opened.run.prompt))) {
      return flakyBlock(ctx.opened, test);
    }
  }
  return null;
}
