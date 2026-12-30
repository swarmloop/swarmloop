import { Injectable } from '@nestjs/common';
import type { BacklogEventRecord, BacklogMessageRecord } from '../../../../history/backlog/writers';
import type { SandboxMount } from '../../../../core/files/sandbox-mount';
import { AppConfig } from '../../../../config/env/env';
import type { StoredAgents } from '../../../../contract/api';
import { plannerAgentsSection } from '../../../../steps/shared/planning/planner-agents';
import { skillInstructionsFor } from '../../../../steps/shared/git-work/project-rules';
import { skillMessage } from '../../../../steps/shared/prompts/skill-prompt';
import { decodeSeen, diffSeen, encodeSeen, type StateChanges } from './turn-changes';
import {
  NONE,
  backlogText,
  briefPath,
  decisionText,
  eventText,
  messageText,
  milestoneText,
  oldDecisionsText,
  tasksText,
} from './turn-lines';
import {
  BacklogTurnState,
  type DecisionState,
  type EndedDecision,
  type RepositoryState,
  type TurnState,
} from './turn-state';

type Section = { heading: string; body: string };

/** The decision lines a brief shows, each with its id, speaker and end, then the pointer to the old lines while any are open. */
function decisionsText(lines: DecisionState[], old: TurnState['oldDecisions']): string {
  return [
    ...(lines.length > 0 ? lines.map(decisionText) : [NONE]),
    ...(old.count > 0 ? ['', oldDecisionsText(old)] : []),
  ].join('\n');
}

/** What the planner reads at a turn, as plain sections. Run keys, slugs and refs are the only names it shows. */
function sectionsOf(state: TurnState, agents: Section): Section[] {
  const { backlog } = state;
  const planned = state.planned.map(milestoneText);
  const messages = state.messages.map(messageText);
  return [
    {
      heading: 'Backlog',
      body: backlogText(backlog),
    },
    { heading: 'Active milestone', body: state.active ? milestoneText(state.active) : NONE },
    { heading: 'Planned milestones', body: planned.length > 0 ? planned.join('\n\n') : NONE },
    { heading: 'Backlog items', body: tasksText(state.items) },
    { heading: 'Decisions', body: decisionsText(state.decisions, state.oldDecisions) },
    {
      heading: 'Messages, oldest first',
      body: [
        ...(messages.length > 0 ? messages : [NONE]),
        '',
        `${state.olderMessages} older messages are left out. The latest messages of the chat, and how many are older, are at GET /backlogs/${backlog.name}/messages.`,
      ].join('\n'),
    },
    { heading: 'Events of this turn', body: state.events.length > 0 ? state.events.map(eventText).join('\n') : NONE },
    agents,
  ];
}

/** What a resumed chat reads: only what changed in the database since it last saw the state, and the items of this turn. */
function changesSections(changes: StateChanges, state: TurnState, ended: EndedDecision[], agents: Section): Section[] {
  const changed = [
    ...changes.changed.map((item) => item.text),
    ...changes.gone.map((key) => `no longer in the backlog: ${key}`),
    ...changes.briefs.map((slug) => `its brief changed: ${briefPath(slug)}`),
  ];
  return [
    { heading: 'Changed tasks, milestones and requirements', body: changed.length > 0 ? changed.join('\n') : NONE },
    { heading: 'New decisions', body: decisionsText(changes.decisions, state.oldDecisions) },
    {
      heading: 'Ended decisions',
      body:
        ended.length > 0
          ? ended.map((item) => `- #${item.id}: ${item.endReason ?? 'no reason given'}`).join('\n')
          : NONE,
    },
    {
      heading: 'Messages of this turn, oldest first',
      body: state.messagesOfTurn.length > 0 ? state.messagesOfTurn.map(messageText).join('\n') : NONE,
    },
    { heading: 'Events of this turn', body: state.events.length > 0 ? state.events.map(eventText).join('\n') : NONE },
    agents,
  ];
}

/** What the follow-up of a turn tells the agent first. */
const FOLLOW_UP_HEAD =
  'These messages and events came while you worked. Give your whole answer again, with its result block, taking them in.';

/** Builds the prompt of a planner turn from the state the database gives, never from a run's chat. */
@Injectable()
export class BacklogTurnPrompt {
  constructor(
    private readonly state: BacklogTurnState,
    private readonly config: AppConfig,
  ) {}

  /**
   * `fresh` starts a chat with the short state brief; `prompt` is what a chat that has seen the state before reads, and
   * equals `fresh` when the stored state is missing or unreadable; `seen` is what to store once the chat has answered.
   * `oldDecisions` is how many old decision lines are open, so the turn's files can name them.
   * `stored` is the owner's choice of agents: the task runs of the backlog start on them, and may split when SPLIT is `auto`.
   */
  async build(
    backlogName: string,
    turnKey: string,
    mounts: SandboxMount[],
    repositories: RepositoryState[],
    stored: StoredAgents | null,
  ): Promise<{
    prompt: string;
    fresh: string;
    seen: string;
    oldDecisions: number;
    instructionsFor: (runtime: string) => string;
  }> {
    const state = await this.state.read(backlogName, turnKey, repositories);
    const names = repositories.map(({ name }) => name);
    const requirements = `Plan the backlog ${backlogName}: answer the messages and the events of this turn.`;
    const agents = plannerAgentsSection(this.config.env, { agents: stored }, this.config.env.SPLIT === 'auto');
    const fresh = skillMessage('backlog-plan', requirements, names, sectionsOf(state, agents), mounts);
    const seen = decodeSeen(state.lastSeen);
    const changes = seen === null ? null : diffSeen(seen, state);
    const ended =
      changes !== null && changes.ended.length > 0
        ? await this.state.endedDecisions(state.backlog.id, changes.ended)
        : [];
    const prompt =
      changes === null
        ? fresh
        : [
            `${requirements} What changed since your last turn:`,
            ...changesSections(changes, state, ended, agents).flatMap(({ heading, body }) => ['', `${heading}:`, body]),
          ].join('\n');
    return {
      prompt,
      fresh,
      seen: encodeSeen(state),
      oldDecisions: state.oldDecisions.count,
      instructionsFor: skillInstructionsFor('backlog-plan', names, mounts, []),
    };
  }

  /** The follow-up of a turn: the messages and events that came after its brief, written as the brief writes them. */
  async followUp(
    backlogName: string,
    turnKey: string,
    added: { messages: BacklogMessageRecord[]; events: BacklogEventRecord[] },
  ): Promise<string> {
    const messages = added.messages.map((message) =>
      messageText({
        id: message.id as number,
        author: message.author,
        at: message.createdAt,
        text: message.text,
        attachments: message.attachments,
      }),
    );
    const events = await this.state.eventsOf(backlogName, turnKey, added.events);
    return [
      FOLLOW_UP_HEAD,
      ...(messages.length > 0 ? ['', 'Messages, oldest first', ...messages] : []),
      ...(events.length > 0 ? ['', 'Events', ...events.map(eventText)] : []),
    ].join('\n');
  }
}
