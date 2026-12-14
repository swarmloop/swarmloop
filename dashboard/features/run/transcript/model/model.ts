import { isReadOnlyGit } from '@contract/documents/git-reads';
import type { StepEvent } from '@contract/steps/step-events';
import { withoutLogs } from './old-log-events';
import type { InterruptionNote } from '@contract/states/interruption';
import { attemptOutcome, whyOf } from './attempt-outcome';
import type { AttemptEnd } from './attempt-outcome';
import { problemOf } from './problems';
import type { Problem } from './problems';
import { actorNamed, eventActorKind } from './actors';
import type { Actor } from './actors';

export type Side = 'left' | 'right';

type AgentStart = Extract<StepEvent, { kind: 'attempt.started' }>['agent'];
type CommandEnd = Extract<StepEvent, { kind: 'command.finished' }>;
type Launched = Extract<StepEvent, { kind: 'agent.launched' }>;
type AgentEnd = Extract<StepEvent, { kind: 'agent.finished' }>;
type SessionChange = Extract<StepEvent, { kind: 'session.changed' }>;
type Manifest = Extract<StepEvent, { kind: 'context.manifest' }>;
type ActivityEnd = Extract<StepEvent, { kind: 'activity.finished' }>;
export type AgentWork = Extract<StepEvent, { kind: 'agent.tool' | 'agent.message' }>;

/** One launch of an agent: what it started with, what it did, and how it ended. */
export interface AgentBubble {
  launched: Launched;
  finished: AgentEnd | null;
  session: SessionChange | null;
  context: Manifest | null;
  work: AgentWork[];
}

/** A named stretch of a step: its commands are folded into it, and the git reads are only counted. */
export interface ActivityNode {
  finished: ActivityEnd | null;
  commands: TranscriptItem[];
  reads: number;
}

/** One card of the feed. `event` is the event it shows; a command also carries the event that ended it. */
export interface TranscriptItem {
  event: StepEvent;
  side: Side;
  end: CommandEnd | null;
  problem: Problem | null;
  bubble?: AgentBubble;
  activity?: ActivityNode;
  /** A run of read-only git queries outside any activity, shown as one card. */
  reads?: number;
  /** How the attempt ended, in words. Set on the card of `attempt.finished`. */
  outcome?: string;
  /** The card before it in the attempt is from the same actor on the same side, so avatar and name show once. */
  grouped?: boolean;
}

export interface AttemptGroup {
  attemptId: string;
  /** The 1-based position of the attempt among the attempts of the step. */
  number: number;
  /** Why the attempt ran: first run, resumed, replay or a return. */
  why: string;
  /** The model of the agent, whether or not it changed. */
  modelName: string | null;
  /** How the attempt ended, in words. Null while it runs. */
  outcome: string | null;
  items: TranscriptItem[];
}

/** Where an issue first appeared, and whether a later pass resolved it. */
export type IssueLinks = Map<
  string,
  { eventId: string; resolved: boolean; title: string; source: string; line: string; returnedTo: string | null }
>;

/** The issues of a run by id, from the events of every step. */
export function issueLinks(events: StepEvent[]): IssueLinks {
  const links: IssueLinks = new Map();
  for (const event of [...events].sort((a, b) => a.seq - b.seq)) {
    if (event.kind === 'issue.opened' && !links.has(event.issueId)) {
      links.set(event.issueId, {
        eventId: event.eventId,
        resolved: false,
        title: event.title,
        source: event.source,
        line: event.line ?? '',
        returnedTo: event.returnedTo ?? null,
      });
    }
    const link = event.kind === 'issue.resolved' ? links.get(event.issueId) : undefined;
    if (link) {
      link.resolved = true;
    }
  }
  return links;
}

/** Inputs of the step go right; everything the step did, or handed on, goes left. */
export function sideOf(event: StepEvent): Side {
  return event.kind === 'input.received' || event.kind === 'handoff.received' ? 'right' : 'left';
}

/** Who a card speaks for: the server, the agent, a person, the pipeline or git. */
export function actorOf(item: TranscriptItem): Actor {
  return actorNamed(item.reads ? 'git' : eventActorKind(item.event));
}

/** Marks a card `grouped` when the one before it has the same side and actor. Apply it to the cards of one attempt. */
export function groupByActor(items: TranscriptItem[]): TranscriptItem[] {
  return items.map((item, index) => {
    const before = items[index - 1];
    const grouped = before !== undefined && before.side === item.side && actorOf(before).kind === actorOf(item).kind;
    return { ...item, grouped };
  });
}

/** An issue shows once in a window: a repeated event for the same issue adds no card. */
function repeatedIssue(shown: Set<string>, event: StepEvent): boolean {
  const keys =
    event.kind === 'issue.opened' || event.kind === 'issue.resolved'
      ? [`${event.kind}:${event.issueId}`]
      : event.kind === 'handoff.received'
        ? event.issueIds.map((id) => `${event.kind}:${id}`)
        : [];
  const all = keys.length > 0 && keys.every((key) => shown.has(key));
  keys.forEach((key) => shown.add(key));
  return all;
}

type HandledEvent = Extract<
  StepEvent,
  {
    kind:
      | 'session.changed'
      | 'context.manifest'
      | 'agent.launched'
      | 'agent.tool'
      | 'agent.message'
      | 'agent.finished'
      | 'activity.started'
      | 'command.started';
  }
>;

/** Builds the cards of one attempt from its events: the folded kinds feed the card they belong to. */
class ItemBuilder {
  readonly items: TranscriptItem[] = [];
  private readonly ends = new Map<string, CommandEnd>();
  private readonly finishes = new Map<string, ActivityEnd>();
  private readonly activities = new Map<string, TranscriptItem>();
  private readonly shown = new Set<string>();
  private bubble: AgentBubble | null = null;
  private session: SessionChange | null = null;
  private context: Manifest | null = null;
  private reads: TranscriptItem | null = null;

  constructor(events: StepEvent[]) {
    for (const event of events) {
      if (event.kind === 'command.finished') {
        this.ends.set(event.spanId, event);
      } else if (event.kind === 'activity.finished') {
        this.finishes.set(event.spanId, event);
      }
    }
    events.forEach((event) => this.add(event));
  }

  private push(item: TranscriptItem): void {
    this.items.push(item);
    this.reads = null;
  }

  private add(event: StepEvent): void {
    if (event.kind === 'session.changed') {
      this.session = event;
    } else if (event.kind === 'context.manifest') {
      this.context = event;
    } else if (event.kind === 'agent.launched') {
      this.launch(event);
    } else if (event.kind === 'agent.tool' || event.kind === 'agent.message') {
      this.bubble?.work.push(event);
    } else if (event.kind === 'agent.finished') {
      this.finishAgent(event);
    } else if (event.kind === 'activity.started') {
      this.openActivity(event);
    } else if (event.kind === 'command.started') {
      this.command(event);
    } else {
      this.pushOther(event);
    }
  }

  /** The kinds that only feed the card of another event show nothing; the rest are cards. The switch is exhaustive: a new event kind does not compile until it is placed. */
  private pushOther(event: Exclude<StepEvent, HandledEvent>): void {
    switch (event.kind) {
      case 'attempt.started':
      case 'command.finished':
      case 'activity.finished':
      case 'host.suspended':
      case 'agent.block':
      case 'agent.relaunched':
        return;
      case 'input.received':
      case 'handoff.received':
      case 'handoff.sent':
      case 'issue.opened':
      case 'issue.resolved':
      case 'artifact.produced':
      case 'attempt.finished':
      case 'attempt.interrupted':
      case 'http.call':
      case 'agent.limited':
      case 'agent.effort_capped':
      case 'agent.loop_hint':
        this.pushCard(event);
    }
  }

  private pushCard(event: StepEvent): void {
    if (!repeatedIssue(this.shown, event)) {
      this.push({ event, side: sideOf(event), end: null, problem: problemOf(event, null) });
    }
  }

  private launch(event: Launched): void {
    this.bubble = { launched: event, finished: null, session: this.session, context: this.context, work: [] };
    this.session = null;
    this.context = null;
    this.push({ event, side: 'left', end: null, problem: null, bubble: this.bubble });
  }

  private finishAgent(event: AgentEnd): void {
    if (this.bubble) {
      this.bubble.finished = event;
      this.bubble = null;
    }
    if (event.killReason) {
      this.push({ event, side: 'left', end: null, problem: problemOf(event, null) });
    }
  }

  private openActivity(event: Extract<StepEvent, { kind: 'activity.started' }>): void {
    const finished = this.finishes.get(event.spanId) ?? null;
    const item: TranscriptItem = {
      event,
      side: 'left',
      end: null,
      problem: finished?.failed ? { cause: finished.result, action: event.title } : null,
      activity: { finished, commands: [], reads: 0 },
    };
    this.activities.set(event.spanId, item);
    this.push(item);
  }

  /** A command goes into its activity. A read-only query is only counted, unless it failed. */
  private command(event: Extract<StepEvent, { kind: 'command.started' }>): void {
    const end = this.ends.get(event.spanId) ?? null;
    const parent = event.parentSpanId ? this.activities.get(event.parentSpanId)?.activity : undefined;
    const failed = end !== null && ((end.exitCode !== 0 && !end.answer) || end.timedOut || end.cancelled);
    const read = isReadOnlyGit(event.executable, event.args) && !failed;
    if (parent) {
      if (read) {
        parent.reads += 1;
      } else {
        parent.commands.push({ event, side: 'left', end, problem: null });
      }
    } else if (read && this.reads) {
      this.reads.reads = (this.reads.reads ?? 0) + 1;
    } else if (read) {
      this.reads = { event, side: 'left', end, problem: null, reads: 1 };
      this.items.push(this.reads);
    } else {
      this.push({ event, side: 'left', end, problem: problemOf(event, end) });
    }
  }
}

function itemsOf(events: StepEvent[]): TranscriptItem[] {
  return new ItemBuilder(events).items;
}

function isAttemptEnd(event: StepEvent): event is AttemptEnd {
  return event.kind === 'attempt.finished' || event.kind === 'attempt.interrupted';
}

/** The attempts of a step in the order they started, each with its events in `seq` order. */
export function groupByAttempt(recorded: StepEvent[], notes?: ReadonlyMap<string, InterruptionNote>): AttemptGroup[] {
  const ordered = withoutLogs(recorded).sort((a, b) => a.seq - b.seq);
  const ids = [...new Set(ordered.map((event) => event.attemptId))];
  const groups: AttemptGroup[] = [];
  for (const attemptId of ids) {
    const own = ordered.filter((event) => event.attemptId === attemptId);
    const ended = own.filter(isAttemptEnd);
    const note = notes?.get(attemptId);
    const agent = own.reduce<AgentStart>(
      (found, event) => (event.kind === 'attempt.started' ? event.agent : found),
      null,
    );
    groups.push({
      attemptId,
      number: groups.length + 1,
      why: whyOf(own, groups.length + 1),
      modelName: agent?.model ?? null,
      outcome: ended.length > 0 ? attemptOutcome(own, ended[ended.length - 1], note) : null,
      items: itemsOf(own).map((item) =>
        isAttemptEnd(item.event) ? { ...item, outcome: attemptOutcome(own, item.event, note) } : item,
      ),
    });
  }
  return groups;
}

/** The `eventId` of the first problem of the step (null when it had none), and how many problems it recorded. */
export function problemSummary(events: StepEvent[]): { firstId: string | null; count: number } {
  const problems = groupByAttempt(events)
    .flatMap((group) => group.items)
    .filter((item) => item.problem);
  return { firstId: problems[0]?.event.eventId ?? null, count: problems.length };
}
