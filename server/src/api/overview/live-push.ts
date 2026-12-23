import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import type { OverviewRange, OverviewView, RunsView } from '../../contract/api';
import type { ViewPart } from '../../contract/views/live';
import { viewPartOf } from '../../contract/views/live-parts';
import { Clock } from '../../core/clock';
import { backgroundWork } from '../../core/runtime/background-work';
import type { BacklogChange, LiveChange } from '../../live/change';
import { AllTimeFactsService } from './all-time-facts';
import { KeptOverview, queryKey, type OverviewQuery } from './figures/kept-overview';
import { OverviewService } from './overview.service';
import { figureKeysOf, mergeChanged } from './shown-changes';
import { BacklogFacts } from './scopes/backlog-facts';

/** The part of a socket the push needs: its id and the `overview` event. */
export interface OverviewSocket {
  id: string;
  emit(event: 'overview', entry: { range: OverviewRange; part: ViewPart<OverviewView> }): unknown;
}

/** How often each watched query is answered again: the elapsed times and the time since the last merge move with the clock. */
const REANSWER_MS = 60_000;

interface Watching {
  socket: OverviewSocket;
  query: OverviewQuery;
  /** The view last sent to this socket; null before the first one, so the first message is the whole view. */
  last: OverviewView | null;
}

/**
 * Each socket's Overview query and the answer last sent it, so a change sends an answer only to the sockets it changed for.
 * The answers come from the figures KeptOverview keeps, the all-time facts and fresh backlog facts, never from a full
 * count in a live update. While any socket watches, a timer answers each query again once a minute.
 */
@Injectable()
export class LivePush implements OnModuleDestroy {
  private readonly logger = new Logger(LivePush.name);
  private readonly work = backgroundWork.owner('LivePush');
  private readonly watching = new Map<string, Watching>();
  /** The pass that answers the queries: one at a time, so answers go out in the order they were worked out. */
  private pass: Promise<void> = Promise.resolve();
  private timer: ReturnType<typeof setInterval> | undefined;
  /** The run list of the latest refresh: what a count that ends answers with. */
  private view: RunsView | undefined;
  private readonly stopListening: Array<() => void>;

  constructor(
    private readonly overview: OverviewService,
    private readonly kept: KeptOverview,
    private readonly allTime: AllTimeFactsService,
    private readonly clock: Clock,
    private readonly backlogs: BacklogFacts,
  ) {
    const answerAgain = (): void => void this.answerAll(false);
    this.stopListening = [this.kept.onCounted(answerAgain), this.allTime.onCounted(answerAgain)];
  }

  /** Stops listening and the timer, and waits for the pass that is running. */
  async onModuleDestroy(): Promise<void> {
    this.stopListening.forEach((stop) => stop());
    this.stopTimer();
    await this.work.settled();
  }

  /** Records the socket's query, in place of an earlier one, and sends it the answer at once; the figures are kept. */
  async watch(socket: OverviewSocket, query: OverviewQuery, view: RunsView): Promise<void> {
    const watching: Watching = { socket, query, last: null };
    const earlier = this.watching.get(socket.id);
    this.watching.set(socket.id, watching);
    this.startTimer();
    if (earlier) {
      this.dropUnwatched(earlier.query);
    }
    // The changes that come while the figures are counted are kept for them.
    const window = this.kept.begin();
    try {
      const counted = await this.overview.figuresOf(query.range, query.tz);
      const facts = await this.allTime.of(view);
      const backlogFacts = await this.backlogs.reread();
      // The socket left, or asked again, while the answer was worked out.
      if (this.watching.get(socket.id) === watching) {
        const figures = await this.kept.seed(query, counted, window);
        const blockCosts = await this.backlogs.blockCostsOf(figures, backlogFacts);
        this.send(watching, figures.answer(view, facts, backlogFacts, this.clock.now(), blockCosts));
      }
    } finally {
      this.kept.release(window);
    }
  }

  /**
   * Moves the kept figures by the runs whose change they show and by a backlog change, then answers each distinct query
   * from them to the sockets, the parts that differ from what they last got. The backlog facts are read again only for a
   * backlog change or a merge; a change of figures alone answers with the facts kept.
   */
  async refresh(view: RunsView, changes: LiveChange[], backlogChanges: BacklogChange[]): Promise<void> {
    this.view = view;
    const backlogChanged = backlogChanges.length > 0;
    await this.kept.move(figureKeysOf(changes), backlogChanged);
    await this.answerAll(backlogChanged || mergeChanged(changes));
  }

  /** The socket left: it is no longer answered, and a query nobody watches is no longer kept. */
  forget(socketId: string): void {
    const left = this.watching.get(socketId);
    this.watching.delete(socketId);
    if (left) {
      this.dropUnwatched(left.query);
    }
    if (this.watching.size === 0) {
      this.stopTimer();
    }
  }

  private startTimer(): void {
    this.timer ??= setInterval(() => void this.answerAll(true), REANSWER_MS);
    this.timer.unref();
  }

  private stopTimer(): void {
    clearInterval(this.timer);
    this.timer = undefined;
  }

  /**
   * Answers the queries after the pass before; a pass that fails is logged and the next one runs. `reread` reads the
   * backlog facts again, else the kept read answers.
   */
  private answerAll(reread: boolean): Promise<void> {
    this.pass = this.work.track(
      this.pass
        .then(() => this.answerEach(reread))
        .catch((error) => this.logger.warn(`the overview was not answered again: ${String(error)}`)),
    );
    return this.pass;
  }

  /** Answers each query that has figures and all-time facts counted; the others are answered when they are. */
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
    const backlogFacts = await (reread ? this.backlogs.reread() : this.backlogs.current());
    for (const [first, ...rest] of groups.values()) {
      const figures = this.kept.figures(first.query);
      const allTime = this.allTime.current(view);
      if (figures && allTime) {
        const blockCosts = await this.backlogs.blockCostsOf(figures, backlogFacts);
        const answer = figures.answer(view, allTime, backlogFacts, this.clock.now(), blockCosts);
        for (const watching of [first, ...rest]) {
          this.send(watching, answer);
        }
      }
    }
  }

  private dropUnwatched(query: OverviewQuery): void {
    const key = queryKey(query);
    if (![...this.watching.values()].some((watching) => queryKey(watching.query) === key)) {
      this.kept.drop(query);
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
