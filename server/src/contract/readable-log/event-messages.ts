import type { StepEvent } from '../steps/step-events';
import { codeKind, type LogMessage } from './readable-log';

/** A stored agent event with the output of its tool call, when it had one. */
interface EventWithOutput {
  event: StepEvent;
  output: string | null;
}

function messageOf(type: string, text: string): LogMessage {
  return { type, text, code: codeKind({ type, text }) };
}

/** The raw view's messages from stored events: what `logMessages` gives for the raw stream the events were made from. */
export function eventMessages(entries: EventWithOutput[]): LogMessage[] {
  return entries.flatMap(({ event, output }): LogMessage[] => {
    if (event.kind === 'agent.message') {
      return [messageOf('assistant', event.text)];
    }
    if (event.kind === 'agent.tool') {
      const text = [event.detail ?? event.target, output ?? ''].filter((part) => part !== '').join('\n');
      return [messageOf(event.tool, text)];
    }
    if (event.kind === 'agent.block' && !(event.block === 'result' && event.text === '')) {
      return [messageOf(event.type, event.text)];
    }
    return [];
  });
}
