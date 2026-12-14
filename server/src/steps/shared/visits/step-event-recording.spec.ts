import { Logger } from '@nestjs/common';
import type { StepEventDraft } from '../../../contract/steps/step-events';
import type { StepEventLog } from '../../../history/documents/step-event.log';
import { stepEventSink } from './step-event-recording';

const EVENT = {
  payloadVersion: 1,
  eventId: 'e1',
  runId: 1,
  attemptId: 'a',
  step: 'implement',
  occurredAt: '2026-01-01T00:00:00.000Z',
  parentSpanId: null,
  kind: 'attempt.finished',
  route: 'ok',
  summary: 'done',
} as StepEventDraft;

/** A log that keeps what it is asked to append. */
function fakeLog(fail = false) {
  const appended: Array<{ events: StepEventDraft[]; outputs: Array<{ index: number; text: string }> | undefined }> = [];
  const log = {
    append: (events: StepEventDraft[], outputs?: Array<{ index: number; text: string }>) => {
      appended.push({ events, outputs });
      return fail ? Promise.reject(new Error('disk full')) : Promise.resolve();
    },
  } as unknown as StepEventLog;
  return { log, appended };
}

describe('stepEventSink', () => {
  it('appends an event with no output as it is', async () => {
    const { log, appended } = fakeLog();
    await stepEventSink(log)(EVENT);
    expect(appended).toEqual([{ events: [EVENT], outputs: [] }]);
  });

  it('appends the output of a tool call beside its event, as the output of position 0', async () => {
    const { log, appended } = fakeLog();
    await stepEventSink(log)(EVENT, 'full output');
    expect(appended).toEqual([{ events: [EVENT], outputs: [{ index: 0, text: 'full output' }] }]);
  });

  it('logs a failed append and does not throw', async () => {
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    try {
      await expect(stepEventSink(fakeLog(true).log)(EVENT, 'x')).resolves.toBeUndefined();
      expect(error).toHaveBeenCalledWith(expect.stringContaining('attempt.finished of implement was not recorded'));
    } finally {
      error.mockRestore();
    }
  });
});
