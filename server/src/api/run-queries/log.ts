import { open, stat } from 'fs/promises';
import { NotFoundException } from '@nestjs/common';
import type { AppConfig } from '../../config/env/env';
import { checkOutputPath } from '../../core/output/check-output';
import { runLogFile } from '../../core/output/run-logs';
import { redact } from '../../config/env/redact';
import type { LogPage } from '../../contract/api';
import type { LogEventReader } from '../../contract/readable-log/events';
import { logMessages } from '../../contract/readable-log/readable-log';
import { runtimeFor } from '../../integrations/agent-runtime/agent-runtime.registry';
import type { CheckCommandRepository } from '../../history/commands/check-command.repository';
import type { RunRepository } from '../../history/runs/run.repository';
import { root } from '../../history/files/run-paths';
import { logPaging, requireRun } from './run';

/** The steps whose output is a shell log in the run's log folder (`<step>-output-log.txt`): the setup and the checks. */
const SHELL_LOG_STEPS = ['setup', 'checks'];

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

/** The size of a visit's log: a shell step's output file, by its path. An agent's output is stored as events, so 0. */
export async function visitLogSize(
  config: AppConfig,
  key: string,
  step: string,
  attemptId: string | null,
): Promise<{ attemptId: string | null; logBytes: number }> {
  const logBytes = SHELL_LOG_STEPS.includes(step) ? await fileSize(runLogFile(root(config), key, `${step}-output`)) : 0;
  return { attemptId, logBytes };
}

/** How many bytes a log read serves when the client names no size. */
const DEFAULT_LOG_BYTES = 1024 * 1024;

/** What a log read is asked for: its size and place, and whether the text is also read into messages. */
interface LogRead {
  before?: number;
  size?: number;
  reader: LogEventReader | null;
}

/** A redacted log text with its position, and its messages when the read has a reader for them. */
function page(text: string, length: number, from: number, reader: LogEventReader | null): LogPage {
  return { text, length, from, ...(reader ? { messages: logMessages(text, reader) } : {}) };
}

/** The reader of a read that asks for messages: the run's runtime's. A read that does not ask gets none, so its text is not parsed. */
function readerOf(query: { messages?: string }, run: { runtime: string }): LogEventReader | null {
  return query.messages === '1' ? runtimeFor(run.runtime).logEvent : null;
}

/**
 * One positioned read of a file log: `size` bytes ending at `before` (the end of the file when absent). The slice starts at
 * a line start, so the first partial line is left to the earlier part. Null when the file is gone.
 */
async function readSlice(path: string, { before, size = DEFAULT_LOG_BYTES, reader }: LogRead): Promise<LogPage | null> {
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
      return page(redact(bytes.toString('utf8')), length, 0, reader);
    }
    // bytes[0] is the byte before the slice: a newline there, or the first one after it, ends the partial line. A slice
    // that would be left empty is one long line, so it is served whole from its start and the earlier part still moves.
    const skip = bytes.indexOf(10) + 1 || 1;
    const whole = skip >= bytes.length;
    return page(
      redact(bytes.subarray(whole ? 1 : skip).toString('utf8')),
      length,
      start - 1 + (whole ? 1 : skip),
      reader,
    );
  } catch {
    return null;
  }
}

/**
 * The output of a shell step (setup or checks), redacted, read by its path in the run's log folder. The run and the step
 * are checked against the run list and the shell steps before a path is built, so raw input never forms one.
 */
export async function readStepLog(
  runs: RunRepository,
  config: AppConfig,
  key: string,
  step: string,
  query: { before?: string; size?: string; messages?: string } = {},
): Promise<LogPage> {
  const run = await requireRun(runs, key);
  if (!SHELL_LOG_STEPS.includes(step)) {
    throw new NotFoundException(`${step} has no log`);
  }
  const slice = await readSlice(runLogFile(root(config), run.key, `${step}-output`), {
    ...logPaging(query),
    reader: readerOf(query, run),
  });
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
  query: { before?: string; size?: string; messages?: string } = {},
): Promise<LogPage> {
  const run = await requireRun(runs, key);
  const index = /^\d+$/.test(command) ? Number(command) : -1;
  const rows = await commands.list(run.id);
  const attemptId = attempt || rows.at(-1)?.attemptId || '';
  const stored = rows.find((row) => row.attemptId === attemptId && row.commandIndex === index);
  if (!stored) {
    throw new NotFoundException(`${command} is not a check command of ${attemptId || 'this run'}`);
  }
  const path = checkOutputPath(root(config), run.key, 'checks', stored.attemptId, stored.commandIndex);
  const slice = await readSlice(path, { ...logPaging(query), reader: readerOf(query, run) });
  if (slice === null) {
    throw new NotFoundException(`check command ${command} has no log yet`);
  }
  return slice;
}
