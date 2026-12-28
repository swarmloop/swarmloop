import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import type { OverviewView, RunsView } from '../../contract/api';
import type { ViewPart } from '../../contract/views/live';
import { viewPartOf } from '../../contract/views/live-parts';
import { Clock } from '../../core/clock';
import { backgroundWork } from '../../core/runtime/background-work';
import { inOperation } from '../../core/runtime/operation';
import type { BacklogChange, LiveChange } from '../../live/change';
import { OverviewService } from './overview.service';
import { figureKeysOf, mergeChanged } from './shown-changes';
import { BacklogFacts } from './scopes/backlog-facts';

/** What a socket is asked: the viewer's time-zone offset. */
export interface OverviewQuery {
  tz: number;
}

/** The part of a socket the push needs: its id and the `overview` event. */
export interface OverviewSocket {
  id: string;
  emit(event: 'overview', entry: { part: ViewPart<OverviewView> }): unknown;
}

interface Watching {
  socket: OverviewSocket;
  query: OverviewQuery;
  /** The view last sent to this socket; null before the first one, so the first message is the whole view. */
  last: OverviewView | null;
}

/**
 * Each socket's Overview query and the answer last sent it, so a change sends an answer only to the sockets it changed for.
 * Every answer is worked out from the held backlog facts and the kept quarter rows when a change asks for it (a figure, a
 * merge, an estimate or a backlog); no timer answers again.
 */
@Injectable()
export class LivePush implements OnModuleDestroy {
  private readonly logger = new Logger(LivePush.name);
  private readonly work = backgroundWork.owner('LivePush');
  private readonly watching = new Map<string, Watching>();
  /** The run list of the latest refresh: what an answer is worked out with. */
  private view: RunsView | undefined;

  constructor(
    private readonly overview: OverviewService,
    private readonly clock: Clock,
    private readonly backlogs: BacklogFacts,
  ) {}

  /** Waits for the pass that is running. */
  async onModuleDestroy(): Promise<void> {
    await this.work.close();
  }

  /** Records the socket's query, in place of an earlier one, and sends it the answer at once. */
  async watch(socket: OverviewSocket, query: OverviewQuery, view: RunsView): Promise<void> {
    const watching: Watching = { socket, query, last: null };
    this.watching.set(socket.id, watching);
    const answer = await this.overview.answer(view, query.tz);
    // The socket left, or asked again, while the answer was worked out.
    if (this.watching.get(socket.id) === watching) {
      this.send(watching, answer);
    }
  }

  /**
   * Answers each distinct query once, to the sockets that watch it, with the parts that differ from what they last got,
   * when a change names a run whose figures show, a merge, an estimate or a backlog. The answer comes from the held
   * backlog facts, which the publisher brought up to date with the batch before this call.
   */
  async refresh(view: RunsView, changes: LiveChange[], backlogChanges: BacklogChange[]): Promise<void> {
    this.view = view;
    if (figureKeysOf(changes).length === 0 && !mergeChanged(changes) && backlogChanges.length === 0) {
      return;
    }
    await this.answerAll();
  }

  /** Whether a socket watches an Overview query, so a change is answered from the held backlog facts. */
  watched(): boolean {
    return this.watching.size > 0;
  }

  /** The socket left: it is no longer answered. */
  forget(socketId: string): void {
    this.watching.delete(socketId);
  }

  /** Answers the queries after the pass before, one at a time, so answers go out in the order they were worked out; a pass that fails is logged and the next one runs. */
  private answerAll(): Promise<void> {
    return this.work
      .queue(() => inOperation({ kind: 'live', name: 'live overview' }, () => this.answerEach()))
      .catch((error) => this.logger.warn(`the overview was not answered again: ${String(error)}`));
  }

  /** Answers each distinct query of the sockets that watch, from the held backlog facts. */
  private async answerEach(): Promise<void> {
    const view = this.view;
    if (!view || this.watching.size === 0) {
      return;
    }
    const groups = new Map<number, Watching[]>();
    for (const watching of this.watching.values()) {
      groups.set(watching.query.tz, [...(groups.get(watching.query.tz) ?? []), watching]);
    }
    const facts = await this.backlogs.held();
    for (const sockets of groups.values()) {
      const figures = await this.overview.figuresOf(sockets[0].query.tz, facts, view);
      const answer = figures.answer(view, facts, this.clock.now());
      for (const watching of sockets) {
        this.send(watching, answer);
      }
    }
  }

  private send(watching: Watching, answer: OverviewView): void {
    const part = viewPartOf(watching.last, answer);
    if (part) {
      watching.last = answer;
      watching.socket.emit('overview', { part });
    }
  }
}
