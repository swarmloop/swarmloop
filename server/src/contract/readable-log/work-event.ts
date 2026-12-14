import type { StepEventBody } from '../steps/step-events';
import type { AgentWork } from './work-feed';

/** The step event an agent's work is stored as, and the full output of its tool call, kept apart from the event. */
interface WorkEvent {
  body: StepEventBody;
  output?: string;
}

/** A tool call is an `agent.tool` with its output beside it, a message an `agent.message`, any other block an `agent.block`. */
export function workEvent(work: AgentWork): WorkEvent {
  if (work.kind === 'message') {
    return { body: { kind: 'agent.message', text: work.text, chars: work.text.length } };
  }
  if (work.kind === 'block') {
    const { kind: _kind, ...block } = work;
    return { body: { kind: 'agent.block', ...block } };
  }
  const { kind: _kind, output, ...tool } = work;
  return { body: { kind: 'agent.tool', ...tool }, ...(output === '' ? {} : { output }) };
}
