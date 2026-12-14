import { open, stat } from 'fs/promises';
import { NotFoundException } from '@nestjs/common';
import type { AppConfig } from '../../config/env/env';
import { pipelineStepOf } from '../../contract/steps/steps';
import { knownAttempts, listOutputNames, OutputFiles } from '../../core/output/attempt-output';
import { OUTPUT_STEPS } from '../../core/files/run-files';
import { checkOutputPath } from '../../core/output/check-output';
import type { RunEntity, StepStatEntity } from '../../history/entities';
import { redact } from '../../config/env/redact';
import type { CheckCommandRepository } from '../../history/commands/check-command.repository';
import type { RunRepository } from '../../history/runs/run.repository';
import type { VisitRepository } from '../../history/visits/visit.repository';
import { root } from '../../history/files/run-paths';
import { logPaging, requireRun } from './run';

/**
 * The output files of one request. The attempt ids the run's stats hold find a visit's file with no listing;
 * `listing` is for a lookup that has no attempt id to start from, which reads the names of `data/` once, asynchronously.
 */
export async function outputsOf(
  config: AppConfig,
  run: RunEntity,
  stats: StepStatEntity[],
  listing: boolean,
): Promise<OutputFiles> {
  const dir = root(config);
  return new OutputFiles(
    dir,
    listing ? { names: await listOutputNames(dir) } : { attempts: knownAttempts(run.activeAttempt, stats) },
  );
}

/** An attempt is known when a stored stat of this step (or its code-review parent), the active attempt, or (for a reviewer, whose own visits store no attempt id) an attempt file of the step names it. */
async function knownAttempt(
  outputs: OutputFiles,
  run: RunEntity,
  stats: StepStatEntity[],
  step: string,
  attempt: string,
): Promise<boolean> {
  const owner = pipelineStepOf(step);
  return (
    (step.startsWith('code-review-') && (await outputs.attemptIds(run.key, step)).includes(attempt)) ||
    stats.some((stat) => stat.attemptId === attempt && (stat.step === step || stat.step === owner)) ||
    (run.activeAttempt === attempt && (run.currentStep === step || run.currentStep === owner))
  );
}

/** The size of a text held in memory. */
export function textSize(text: string): { logBytes: number } {
  return { logBytes: Buffer.byteLength(text) };
}

/** The size of a file log from its stat, never from its content. */
async function fileSize(path: string): Promise<number> {
  try {
    return (await stat(path)).size;
  } catch {
    return 0;
  }
}

/** The size of a visit's log: its attempt file, or 0 bytes when there is none. */
export async function logSize(
  outputs: OutputFiles,
  key: string,
  step: string,
  attemptId: string | null,
): Promise<{ attemptId: string | null; logBytes: number }> {
  const path = attemptId ? await outputs.path(key, step, attemptId) : null;
  return { attemptId, logBytes: path ? await fileSize(path) : 0 };
}

/**
 * The attempt whose file is a visit's log. A reviewer's own visit stores no attempt id, so its latest visit takes the
 * active attempt while the review runs, else the newest attempt file of the step.
 */
async function visitAttempt(
  outputs: OutputFiles,
  run: RunEntity,
  stat: StepStatEntity,
  latest: boolean,
  reviewRunning: boolean,
): Promise<string | null> {
  if (stat.attemptId || !latest || !stat.step.startsWith('code-review-')) {
    return stat.attemptId;
  }
  return reviewRunning ? run.activeAttempt : ((await outputs.attemptIds(run.key, stat.step))[0] ?? null);
}

/** The size of a stored visit's log, from its file. */
export async function visitLogSize(
  outputs: OutputFiles,
  run: RunEntity,
  step: string,
  stat: StepStatEntity,
  { latest = false, reviewRunning = false } = {},
): ReturnType<typeof logSize> {
  return logSize(outputs, run.key, step, await visitAttempt(outputs, run, stat, latest, reviewRunning));
}

/** A log text read for a client: the part asked for, where it starts and where the whole file ends, both in bytes. */
export interface LogRead {
  text: string;
  length: number;
  from: number;
}

/** How many bytes a log read serves when the client names no size. */
const DEFAULT_LOG_BYTES = 1024 * 1024;

/**
 * One positioned read of a file log: `size` bytes ending at `before` (the end of the file when absent). The slice starts at
 * a line start, so the first partial line is left to the earlier part. Null when the file is gone.
 */
async function readSlice(
  path: string,
  { before, size = DEFAULT_LOG_BYTES }: { before?: number; size?: number },
): Promise<LogRead | null> {
  try {
    const length = (await stat(path)).size;
    const end = Math.min(before ?? length, length);
    const start = Math.max(0, end - size);
    const wanted = end - start + (start > 0 ? 1 : 0);
    const buffer = Buffer.alloc(wanted);
    const handle = await open(path, 'r');
    let read: number;
    try {
      ({ bytesRead: read } = await handle.read(buffer, 0, wanted, start > 0 ? start - 1 : 0));
    } finally {
      await handle.close();
    }
    const bytes = buffer.subarray(0, read);
    if (start === 0) {
      return { text: redact(bytes.toString('utf8')), length, from: 0 };
    }
    // bytes[0] is the byte before the slice: a newline there, or the first one after it, ends the partial line. A slice
    // that would be left empty is one long line, so it is served whole from its start and the earlier part still moves.
    const skip = bytes.indexOf(10) + 1 || 1;
    const whole = skip >= bytes.length;
    return {
      text: redact(bytes.subarray(whole ? 1 : skip).toString('utf8')),
      length,
      from: start - 1 + (whole ? 1 : skip),
    };
  } catch {
    return null;
  }
}

/**
 * The raw log of one attempt of a step, redacted. The run, step and attempt are checked against the list and the history
 * before a path is built, so raw input never forms one.
 */
export async function readStepLog(
  runs: RunRepository,
  visits: VisitRepository,
  config: AppConfig,
  key: string,
  step: string,
  attempt: string | null,
  query: { before?: string; size?: string } = {},
): Promise<LogRead> {
  const run = await requireRun(runs, key);
  if (!OUTPUT_STEPS.includes(step)) {
    throw new NotFoundException(`${step} has no log`);
  }
  const stats = await visits.listStats(run.id);
  const outputs = await outputsOf(config, run, stats, !attempt || step.startsWith('code-review-'));
  if (attempt && !(await knownAttempt(outputs, run, stats, step, attempt))) {
    throw new NotFoundException(`${attempt} is not an attempt of ${step}`);
  }
  const path = await outputs.path(run.key, step, attempt);
  const slice = path ? await readSlice(path, logPaging(query)) : null;
  if (slice === null) {
    throw new NotFoundException(`${step} has no log`);
  }
  return slice;
}

/**
 * The full output of one check command, redacted. The attempt (the newest one when none is given) and the index must
 * name a stored command row before a path is built.
 */
export async function readCheckLog(
  runs: RunRepository,
  commands: CheckCommandRepository,
  config: AppConfig,
  key: string,
  attempt: string | null,
  command: string,
  query: { before?: string; size?: string } = {},
): Promise<LogRead> {
  const run = await requireRun(runs, key);
  const index = /^\d+$/.test(command) ? Number(command) : -1;
  const rows = await commands.list(run.id);
  const attemptId = attempt || rows.at(-1)?.attemptId || '';
  const stored = rows.find((row) => row.attemptId === attemptId && row.commandIndex === index);
  if (!stored) {
    throw new NotFoundException(`${command} is not a check command of ${attemptId || 'this run'}`);
  }
  const path = checkOutputPath(root(config), run.key, 'checks', stored.attemptId, stored.commandIndex);
  const slice = await readSlice(path, logPaging(query));
  if (slice === null) {
    throw new NotFoundException(`check command ${command} has no log yet`);
  }
  return slice;
}
