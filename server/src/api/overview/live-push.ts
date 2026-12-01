import { Injectable, type OnModuleDestroy } from '@nestjs/common';
import type { OverviewView, RunsView } from '../../contract/api';
import { Clock } from '../../core/clock';
import { AllTimeFactsService } from './all-time-facts';
import { KeptOverview, queryKey, type OverviewQuery } from './figures/kept-overview';
import { OverviewService } from './overview.service';

/** The part of a socket the push needs: its id and the `overview` event. */
export interface OverviewSocket {
  id: string;
  emit(event: 'overview', view: OverviewView): unknown;
}

interface Watching {
  socket: OverviewSocket;
  query: OverviewQuery;
  /** The JSON of the answer last sent to this socket; undefined before the first one. */
  sent: string | undefined;
}

/**
 * Each socket's Overview query and the answer last sent it, so a change sends an answer only to the sockets it changed for.
 * The answers come from the figures KeptOverview keeps and the all-time facts, never from a full count in a live update.
 */
@Injectable()
export class LivePush implements OnModuleDestroy {
  private readonly watching = new Map<string, Watching>();
  /** The run list of the latest refresh: what a count that ends answers with. */
  private view: RunsView | undefined;
  private readonly stopListening: Array<() => void>;

  constructor(
    private readonly overview: OverviewService,
    private readonly kept: KeptOverview,
    private readonly allTime: AllTimeFactsService,
    private readonly clock: Clock,
  ) {
    const answerAgain = (): void => this.answerAll();
    this.stopListening = [this.kept.onCounted(answerAgain), this.allTime.onCounted(answerAgain)];
  }

  onModuleDestroy(): void {
    this.stopListening.forEach((stop) => stop());
  }

  /** Records the socket's query, in place of an earlier one, and sends it the answer at once; the figures are kept. */
  async watch(socket: OverviewSocket, query: OverviewQuery, view: RunsView): Promise<void> {
    const watching: Watching = { socket, query, sent: undefined };
    const earlier = this.watching.get(socket.id);
    this.watching.set(socket.id, watching);
    if (earlier) {
      this.dropUnwatched(earlier.query);
    }
    // The changes that come while the figures are counted are kept for them.
    const window = this.kept.begin();
    try {
      const counted = await this.overview.figuresOf(query.range, query.tz);
      const facts = await this.allTime.of(view);
      // The socket left, or asked again, while the answer was worked out.
      if (this.watching.get(socket.id) === watching) {
        const figures = await this.kept.seed(query, counted, window);
        this.send(watching, figures.answer(view, facts, this.clock.now()));
      }
    } finally {
      this.kept.release(window);
    }
  }

  /**
   * Moves the kept figures by the runs that changed, then answers each distinct query from them to the sockets whose
   * answer differs from the one they last got.
   */
  async refresh(view: RunsView, runKeys: string[]): Promise<void> {
    this.view = view;
    await this.kept.move(runKeys);
    this.answerAll();
  }

  /** The socket left: it is no longer answered, and a query nobody watches is no longer kept. */
  forget(socketId: string): void {
    const left = this.watching.get(socketId);
    this.watching.delete(socketId);
    if (left) {
      this.dropUnwatched(left.query);
    }
  }

  /** Answers each query that has figures and all-time facts counted; the others are answered when they are. */
  private answerAll(): void {
    const view = this.view;
    if (!view) {
      return;
    }
    const groups = new Map<string, Watching[]>();
    for (const watching of this.watching.values()) {
      const key = queryKey(watching.query);
      groups.set(key, [...(groups.get(key) ?? []), watching]);
    }
    for (const [first, ...rest] of groups.values()) {
      const figures = this.kept.figures(first.query);
      const allTime = this.allTime.current(view);
      if (figures && allTime) {
        const answer = figures.answer(view, allTime, this.clock.now());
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
    const json = JSON.stringify(answer);
    if (json !== watching.sent) {
      watching.sent = json;
      watching.socket.emit('overview', answer);
    }
  }
}
