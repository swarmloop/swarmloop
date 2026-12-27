import type { Type } from '@nestjs/common';
import { memoryAgentSteps } from './memory-agent-steps';
import { RunStop } from '../agent/run/stop';
import { AppConfig } from '../config/env/env';
import { Clock } from '../core/clock';
import { PlanChatStore } from '../history/backlog/plan-chat.store';
import { DocumentRepository } from '../history/documents/document.repository';
import { AgentStepRepository } from '../history/visits/agent-step.repository';
import { RunRepository } from '../history/runs/run.repository';
import { VisitRepository } from '../history/visits/visit.repository';
import { VisitStartRepository } from '../history/visits/visit-start.repository';
import { AgentDoor } from '../steps/shared/agent-start/agent-door';
import { AgentCallTextRepository } from '../history/agent-calls/agent-call-text.repository';
import type { AgentLauncher } from '../steps/shared/agent-start/agent-launcher';
import { SpendLimit } from '../steps/shared/limits/spend-limit';
import { TurnInput } from '../steps/shared/visits/turn-input';
import { QuestionHolds } from '../steps/shared/questions/question-holds';

/** Anything that finds the app's providers: the application a spec booted. */
interface Providers {
  get<T>(token: Type<T> | (abstract new (...args: never[]) => T)): T;
}

/** The door of a run's agent starts around a given launcher and the app's repositories, for specs with a fake launcher. */
export function doorAround(
  app: Providers,
  launcher: Pick<AgentLauncher, 'launch'> & Partial<Pick<AgentLauncher, 'refused'>>,
): AgentDoor {
  return new AgentDoor(
    { refused: async () => undefined, ...launcher } as AgentLauncher,
    app.get(RunRepository),
    app.get(VisitRepository),
    app.get(VisitStartRepository),
    app.get(DocumentRepository),
    app.get(SpendLimit),
    app.get(AppConfig),
    app.get(RunStop),
    app.get(Clock),
    app.get(TurnInput),
    app.get(AgentCallTextRepository),
    app.get(AgentStepRepository),
    app.get(QuestionHolds),
    app.get(PlanChatStore),
  );
}

/**
 * A door that launches every outside start through `launch`, hands out start ids, and records the links of visits. Its
 * `agentSteps` hold the sessions of the chats the specs seed.
 */
export function launchingDoor(
  launch: (request: never) => Promise<unknown>,
  links: [string, number][] = [],
  agentSteps: AgentStepRepository = memoryAgentSteps(),
): AgentDoor {
  let started = 0;
  return {
    agentSteps,
    outside: async (start: { admitted?: (id: string) => void }, request: never) => {
      started += 1;
      start.admitted?.(`start-${started}`);
      return launch(request);
    },
    linkVisit: async (startId: string, statId: number) => void links.push([startId, statId]),
    takeRefusal: () => null,
  } as unknown as AgentDoor;
}
