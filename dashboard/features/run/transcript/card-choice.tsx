import type { ReactElement } from 'react';
import { ActionCard } from './action-card';
import { ActivityCard, ReadsCard } from './activity-card';
import { AgentCard, KillCard, type AgentRole } from './agent-card';
import type { AgentLog } from './agent-log';
import { ArtifactCard } from './artifact-card';
import { CommandCard } from './command-card';
import { HandoffCard } from './handoff-card';
import { InputCard } from './input-card';
import { IssueCard } from './issue-card';
import type { IssueLinks, TranscriptItem } from './transcript-model';

/** The cards that read an input, an issue or a handoff. Null for any other kind. */
function readingCard(item: TranscriptItem, runKey: string, issues: IssueLinks, attempt: number): ReactElement | null {
  const { event } = item;
  if (event.kind === 'input.received' || event.kind === 'handoff.received') {
    return <InputCard runKey={runKey} event={event} issues={issues} />;
  }
  if (event.kind === 'issue.opened' || event.kind === 'issue.resolved') {
    return <IssueCard event={event} issues={issues} attempt={attempt} />;
  }
  return event.kind === 'handoff.sent' ? <HandoffCard event={event} issues={issues} /> : null;
}

/** The cards of what the step ran: a command, an activity, an agent. Null for any other kind. */
function workCard(
  item: TranscriptItem,
  agent: AgentLog | null,
  role: AgentRole | null,
  live: boolean,
  activities: boolean,
): ReactElement | null {
  const { event } = item;
  if (event.kind === 'command.started') {
    return <CommandCard event={event} end={item.end} />;
  }
  if (event.kind === 'activity.started') {
    return item.activity && activities ? <ActivityCard event={event} activity={item.activity} live={live} /> : null;
  }
  if (event.kind === 'agent.launched') {
    return item.bubble ? <AgentCard bubble={item.bubble} agent={agent} role={role} /> : null;
  }
  return event.kind === 'agent.finished' ? <KillCard event={event} /> : null;
}

/** The cards of an artifact and of the action kinds. Null for any other kind. */
function actionCard(item: TranscriptItem, runKey: string): ReactElement | null {
  const { event } = item;
  if (event.kind === 'artifact.produced') {
    return <ArtifactCard runKey={runKey} event={event} />;
  }
  const action =
    event.kind === 'attempt.finished' ||
    event.kind === 'attempt.interrupted' ||
    event.kind === 'http.call' ||
    event.kind === 'agent.limited' ||
    event.kind === 'agent.effort_capped' ||
    event.kind === 'agent.loop_hint';
  return action ? <ActionCard event={event} outcome={item.outcome} /> : null;
}

/** The card of one item. The kinds that only feed another card (session, context, tool, message, finished spans) show nothing. */
export function Card({
  runKey,
  item,
  issues,
  attempt,
  agent,
  role,
  live,
  activities,
}: {
  runKey: string;
  item: TranscriptItem;
  issues: IssueLinks;
  attempt: number;
  agent: AgentLog | null;
  role: AgentRole | null;
  live: boolean;
  activities: boolean;
}): ReactElement | null {
  if (item.reads) {
    return <ReadsCard reads={item.reads} />;
  }
  return (
    readingCard(item, runKey, issues, attempt) ??
    workCard(item, agent, role, live, activities) ??
    actionCard(item, runKey)
  );
}
