import type { StepEvent } from '@contract/steps/step-events';

export type ActorKind = 'server' | 'agent' | 'person' | 'pipeline' | 'git';
export interface Actor {
  kind: ActorKind;
  name: string;
}

const ACTOR_NAMES: Record<ActorKind, string> = {
  server: 'Server',
  agent: 'Agent',
  person: 'You',
  pipeline: 'Pipeline',
  git: 'Git',
};

export function actorNamed(kind: ActorKind): Actor {
  return { kind, name: ACTOR_NAMES[kind] };
}

type AgentEvent = Extract<
  StepEvent,
  {
    kind:
      | 'agent.launched'
      | 'agent.finished'
      | 'agent.limited'
      | 'agent.effort_capped'
      | 'agent.loop_hint'
      | 'agent.tool'
      | 'agent.message'
      | 'agent.block'
      | 'agent.relaunched';
  }
>;

function isAgentEvent(event: StepEvent): event is AgentEvent {
  return (
    event.kind === 'agent.launched' ||
    event.kind === 'agent.finished' ||
    event.kind === 'agent.limited' ||
    event.kind === 'agent.effort_capped' ||
    event.kind === 'agent.loop_hint' ||
    event.kind === 'agent.tool' ||
    event.kind === 'agent.message' ||
    event.kind === 'agent.block' ||
    event.kind === 'agent.relaunched'
  );
}

/** The pipeline's and the server's events. The switch is exhaustive: a new event kind does not compile until it is placed. */
function pipelineOrServer(
  event: Exclude<StepEvent, AgentEvent | { kind: 'command.started' | 'input.received' }>,
): ActorKind {
  switch (event.kind) {
    case 'handoff.received':
    case 'handoff.sent':
    case 'issue.opened':
    case 'issue.resolved':
    case 'attempt.started':
    case 'attempt.finished':
    case 'attempt.interrupted':
      return 'pipeline';
    case 'activity.started':
    case 'activity.finished':
    case 'artifact.produced':
    case 'command.finished':
    case 'context.manifest':
    case 'http.call':
    case 'host.suspended':
    case 'session.changed':
      return 'server';
  }
}

/** The actor kind an event speaks for. */
export function eventActorKind(event: StepEvent): ActorKind {
  if (event.kind === 'command.started') {
    return event.executable === 'git' ? 'git' : event.actor;
  }
  if (event.kind === 'input.received') {
    return event.inputKind.startsWith('instructions') ? 'person' : 'pipeline';
  }
  return isAgentEvent(event) ? 'agent' : pipelineOrServer(event);
}
