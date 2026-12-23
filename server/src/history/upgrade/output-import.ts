import { Inject, Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { readFile, stat } from 'fs/promises';
import type { LogEventReader } from '../../contract/readable-log/events';
import { AgentWorkFeed } from '../../contract/readable-log/work-feed';
import { workEvent } from '../../contract/readable-log/work-event';
import type { StepEventDraft } from '../../contract/steps/step-events';
import { withoutLaunchMarkers } from '../../core/files/legacy-output-name';
import { StepEventLog } from '../documents/step-event.log';
import { pastRetention, type LegacyFile } from './legacy-files';

/** Old attempt files carry no runtime, so their reader is any runtime's. */
export const LOG_EVENT_READER = Symbol('LOG_EVENT_READER');

/** Where the events of one attempt go. */
interface Scope {
  runId: number;
  step: string;
  attemptId: string;
  occurredAt: string;
}

/** The events of an agent stream and the outputs of its tool calls, as the live parser settles them. */
function eventsOf(
  stream: string,
  scope: Scope,
  read: LogEventReader,
): { events: StepEventDraft[]; outputs: Array<{ index: number; text: string }> } {
  const feed = new AgentWorkFeed([], read, () => 0);
  const work = [...feed.push(withoutLaunchMarkers(stream)), ...feed.finish()];
  const events: StepEventDraft[] = [];
  const outputs: Array<{ index: number; text: string }> = [];
  for (const item of work) {
    const { body, output } = workEvent(item);
    if (output !== undefined) {
      outputs.push({ index: events.length, text: output });
    }
    events.push({ payloadVersion: 1, eventId: randomUUID(), parentSpanId: null, ...scope, ...body } as StepEventDraft);
  }
  return { events, outputs };
}

/** Reads the output files of agent steps into the events and tool outputs of their attempts. */
@Injectable()
export class OutputImport {
  private readonly logger = new Logger(OutputImport.name);

  constructor(
    private readonly events: StepEventLog,
    @Inject(LOG_EVENT_READER) private readonly read: LogEventReader,
  ) {}

  /**
   * Parses each agent output file of a run within retention, with the parser a running step uses, and replaces the
   * agent messages, tool calls and blocks its attempt has with what the file holds; launch marker lines are dropped so
   * a resumed chat's carried output counts once. A file with no attempt in its name goes under the attempt ''. A file
   * of a run past retention is not read. A file whose step does not resolve, and a file that cannot be read, stays
   * where it is and is logged. Gives the files whose content is now in the database.
   */
  async run(files: readonly LegacyFile[], days: number | null, now: number): Promise<LegacyFile[]> {
    const stored: LegacyFile[] = [];
    for (const file of files) {
      if (file.kind === 'unresolved') {
        this.logger.warn(`${file.path} names no step swarmloop knows; it stays where it is`);
      } else if (file.kind === 'output' && file.run !== null && !pastRetention(file.run, days, now)) {
        if (await this.store(file, file.run.id)) {
          stored.push(file);
        }
      }
    }
    return stored;
  }

  private async store(file: LegacyFile, runId: number): Promise<boolean> {
    try {
      const [text, info] = await Promise.all([readFile(file.path, 'utf8'), stat(file.path)]);
      const scope = { runId, step: file.step, attemptId: file.attemptId ?? '', occurredAt: info.mtime.toISOString() };
      const { events, outputs } = eventsOf(text, scope, this.read);
      if (events.length > 0) {
        await this.events.replaceAgentEvents(runId, file.step, scope.attemptId, events, outputs);
      }
      return true;
    } catch (error) {
      this.logger.warn(`${file.path} was not imported: ${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
  }
}
