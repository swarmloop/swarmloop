import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import type { OverviewRange, OverviewView, RunsView } from '../../contract/api';
import type { ViewPart } from '../../contract/views/live';
import { viewPartOf } from '../../contract/views/live-parts';
import { Clock } from '../../core/clock';
import { backgroundWork } from '../../core/runtime/background-work';
import type { BacklogChange, LiveChange } from '../../live/change';
import { AllTimeFactsService } from './all-time-facts';
import { OverviewService } from './overview.service';
import { figureKeysOf, mergeChanged } from './shown-changes';
import { BacklogFacts } from './scopes/backlog-facts';

/** What a socket is asked: the range and the viewer's time-zone offset. */
export interface OverviewQuery {
  range: OverviewRange;
  tz: number;
}

const queryKey = ({ range, tz }: OverviewQuery): string => `${range}|${tz}`;

/** The part of a socket the push needs: its id and the `overview` event. */
export interface OverviewSocket {
  id: string;
  emit(event: 'overview', entry: { range: OverviewRange; part: ViewPart<OverviewView> }): unknown;
}

interface Watching {
  socket: OverviewSocket;
  query: OverviewQuery;
  /** The view last sent to this socket; null before the first one, so the first message is the whole view. */
  last: OverviewView | null;
}

/**
 * Each socket's Overview query and the answer last sent it, so a change sends an answer only to the sockets it changed for.
 * Every answer is read from kept numbers when a change asks for it (a figure, a merge, an estimate or a backlog); no timer
 * answers again, because the dashboard counts the times on from the times it was sent.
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
    private readonly allTime: AllTimeFactsService,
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
    const answer = await this.overview.answer(view, query.range, query.tz);
    // The socket left, or asked again, while the answer was worked out.
    if (this.watching.get(socket.id) === watching) {
      this.send(watching, answer);
    }
  }

  /**
   * Answers each distinct query once, to the sockets that watch it, with the parts that differ from what they last got,
   * when a change names a run whose figures show, a merge, an estimate or a backlog. The backlog facts are read again for
   * a backlog change or a merge; a change of figures alone answers with the kept facts and their costs and tasks read now.
   */
  async refresh(view: RunsView, changes: LiveChange[], backlogChanges: BacklogChange[]): Promise<void> {
    this.view = view;
    const backlogChanged = backlogChanges.length > 0;
    const merged = mergeChanged(changes);
    if (figureKeysOf(changes).length === 0 && !merged && !backlogChanged) {
      return;
    }
    await this.answerAll(backlogChanged || merged);
  }

  /** The socket left: it is no longer answered. */
  forget(socketId: string): void {
    this.watching.delete(socketId);
  }

  /** Answers the queries after the pass before, one at a time, so answers go out in the order they were worked out; a pass that fails is logged and the next one runs. */
  private answerAll(reread: boolean): Promise<void> {
    return this.work
      .queue(() => this.answerEach(reread))
      .catch((error) => this.logger.warn(`the overview was not answered again: ${String(error)}`));
  }

  /** Answers each distinct query of the sockets that watch; `reread` reads the backlog facts again, else the kept read answers. */
  private async answerEach(reread: boolean): Promise<void> {
    const view = this.view;
    if (!view || this.watching.size === 0) {
      return;
    }
    const groups = new Map<string, Watching[]>();
    for (const watching of this.watching.values()) {
      const key = queryKey(watching.query);
      groups.set(key, [...(groups.get(key) ?? []), watching]);
    }
    const facts = await (reread ? this.backlogs.reread() : this.backlogs.current());
    const allTime = await this.allTime.of();
    for (const [first, ...rest] of groups.values()) {
      const figures = await this.overview.figuresOf(first.query.range, first.query.tz, facts);
      const blockCosts = await this.backlogs.blockCostsOf(figures, facts);
      const answer = figures.answer(view, allTime, facts, this.clock.now(), blockCosts);
      for (const watching of [first, ...rest]) {
        this.send(watching, answer);
      }
    }
  }

  private send(watching: Watching, answer: OverviewView): void {
    const part = viewPartOf(watching.last, answer);
    if (part) {
      watching.last = answer;
      watching.socket.emit('overview', { range: watching.query.range, part });
    }
  }
}
