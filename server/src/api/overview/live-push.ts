import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import type { OverviewRange, OverviewView, RunsView } from '../../contract/api';
import type { ViewPart } from '../../contract/views/live';
import { viewPartOf } from '../../contract/views/live-parts';
import { Clock } from '../../core/clock';
import { backgroundWork } from '../../core/runtime/background-work';
import { inOperation } from '../../core/runtime/operation';
import type { BacklogChange, LiveChange } from '../../live/change';
import type { RangeRunFigures } from '../../history/kept-figures/units/unit-reads';
import { AllTimeFactsService } from './all-time-facts';
import { OverviewService } from './overview.service';
import { figureKeysOf, mergeChanged } from './shown-changes';
import { BacklogFacts } from './scopes/backlog-facts';
import { movesUnits } from './scopes/fact-changes';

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
 * Every answer is worked out from the held backlog facts, the counted runs and the kept quarter rows when a change asks for it
 * (a figure, a merge, an estimate or a backlog); no timer answers again, because the dashboard counts the times on from
 * the times it was sent.
 */
@Injectable()
export class LivePush implements OnModuleDestroy {
  private readonly logger = new Logger(LivePush.name);
  private readonly work = backgroundWork.owner('LivePush');
  private readonly watching = new Map<string, Watching>();
  /** The run list of the latest refresh: what an answer is worked out with. */
  private view: RunsView | undefined;
  /**
   * What the database counted over the runs of each query's range, by query and range start: read again only when a run
   * that counts ended, moved or went, never for an estimate or the spend of a running run.
   */
  private counted = new Map<string, RangeRunFigures>();
  /** How many changes moved the counted runs: an answer that began before one keeps what it counted to itself. */
  private moves = 0;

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
    const answer = await this.overview.answer(view, query.range, query.tz, await this.countedFor(query));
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
    if (movesUnits(changes, backlogChanges)) {
      this.moves += 1;
      this.counted.clear();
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
    if (this.watching.size === 0) this.counted.clear();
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
    const groups = new Map<string, Watching[]>();
    for (const watching of this.watching.values()) {
      const key = queryKey(watching.query);
      groups.set(key, [...(groups.get(key) ?? []), watching]);
    }
    const facts = await this.backlogs.held();
    const allTime = await this.allTime.of();
    const used = new Set<string>();
    for (const [first, ...rest] of groups.values()) {
      const { range, tz } = first.query;
      used.add(this.countedKey(first.query));
      const figures = await this.overview.figuresOf(
        range,
        tz,
        facts,
        view,
        (await this.countedFor(first.query)) ?? this.overview.keptUnits(allTime, facts),
      );
      const blockCosts = await this.backlogs.blockCostsOf(figures, facts);
      const answer = figures.answer(view, allTime, facts, this.clock.now(), blockCosts);
      for (const watching of [first, ...rest]) {
        this.send(watching, answer);
      }
    }
    for (const key of this.counted.keys()) {
      if (!used.has(key)) this.counted.delete(key);
    }
  }

  private countedKey(query: OverviewQuery): string {
    return `${queryKey(query)}|${this.overview.sinceOf(query.range, query.tz)}`;
  }

  /**
   * What the database counted over the runs of the query's range: the held count, else a new one, kept unless a change
   * moved the runs meanwhile. None for all time, which is the kept totals.
   */
  private async countedFor(query: OverviewQuery): Promise<RangeRunFigures | undefined> {
    const since = this.overview.sinceOf(query.range, query.tz);
    if (since === null) return undefined;
    const key = this.countedKey(query);
    const held = this.counted.get(key);
    if (held) return held;
    const moves = this.moves;
    const units = await this.overview.unitsSince(since);
    if (moves === this.moves) this.counted.set(key, units);
    return units;
  }

  private send(watching: Watching, answer: OverviewView): void {
    const part = viewPartOf(watching.last, answer);
    if (part) {
      watching.last = answer;
      watching.socket.emit('overview', { range: watching.query.range, part });
    }
  }
}
