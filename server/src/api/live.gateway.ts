import { Logger, OnModuleDestroy, OnModuleInit, UseFilters } from '@nestjs/common';
import {
  OnGatewayConnection,
  OnGatewayDisconnect,
  OnGatewayInit,
  ConnectedSocket,
  MessageBody,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import Joi from 'joi';
import { Server, Socket } from 'socket.io';
import { ClientToServerEvents, LiveCommand, LiveEvents, ServerToClientEvents } from '../contract/views/live';
import { EventWindow } from './live-event-window';
import { appendPartOf } from '../contract/views/live-parts';
import type { StepEvent } from '../contract/steps/step-events';
import { RunQueriesService } from './run-queries/run-queries.service';
import { LiveFlowRooms, room } from './live-flow-rooms';
import { DoneLatelyService } from './done-lately/done-lately.service';
import { BacklogLive } from './backlogs/backlog-live';
import { LivePublisher } from './live-publisher';
import { LivePush } from './overview/live-push';
import { input } from '../core/input/pipe';
import { overviewMessage } from './overview/range-query';
import { StatsPush } from './stats/push';
import { statsQuery } from './stats/stats.controller';
import { InputRefusal } from './request/input-refusal';
import { RunListRows } from './run-queries/run-list/rows';
import type { OverviewRange, RunsView } from '../contract/api';
import { Clock } from '../core/clock';
import { markEntered } from '../core/output/entered-marks';
import { LiveHub } from '../live/live.hub';
import { LiveWatches } from '../live/watch-registry';
import {
  emptyWatchMessage,
  figuresWatchMessage,
  runsWatchMessage,
  signInWatchMessage,
  stepWatchMessage,
  transcriptWatchMessage,
} from './run-inputs';
import type { BacklogChange, LiveChange } from '../live/change';
import { readDefaultSettings } from '../config/env/load-env';
import { rawEnv } from '../config/env/process-env';
import { allowedOrigins, originAllowed } from '../live/origins';
import { AuthService } from '../auth/sessions/auth.service';
import { ContainerGate } from '../sandbox/containers/container-gate';
import { isAllowedHost } from './request/allowed-hosts';
import { RunUsageReader } from './run-usage';

/** The message form of the Stats query: null says the socket shows no Stats any more. */
const statsMessage = statsQuery.allow(null).required();

/** Changes and spends within this window are published as one batch. */
const BATCH_MS = 100;

const PUBLIC_URL = () => rawEnv().SWARMLOOP_PUBLIC_URL ?? readDefaultSettings().SWARMLOOP_PUBLIC_URL;

/** socket.io handshakes bypass Express middleware, so the Host and Origin rules are applied here. */
export function allowHandshake(
  request: { headers: { host?: string; origin?: string } },
  done: (error: string | null, ok: boolean) => void,
): void {
  const { host, origin } = request.headers;
  done(null, isAllowedHost(host, PUBLIC_URL()) && (origin === undefined || originAllowed(origin, PUBLIC_URL())));
}

@UseFilters(InputRefusal)
@WebSocketGateway({
  cors: { origin: allowedOrigins(PUBLIC_URL()), credentials: true },
  transports: ['websocket'],
  allowRequest: allowHandshake,
})
export class LiveGateway
  implements OnModuleInit, OnModuleDestroy, OnGatewayConnection, OnGatewayDisconnect, OnGatewayInit
{
  @WebSocketServer()
  server!: Server<ClientToServerEvents, ServerToClientEvents>;

  private readonly logger = new Logger(LiveGateway.name);
  private readonly stop: Array<() => void> = [];
  private readonly flows: LiveFlowRooms;
  private readonly publisher: LivePublisher;
  private batch: LiveChange[] = [];
  /** Keys whose in-flight spend moved in this batch. */
  private readonly spent = new Set<string>();
  private backlogBatch: BacklogChange[] = [];
  private readonly work = new Set<Promise<unknown>>();
  private batchTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly eventWindow = new EventWindow((key, events) => this.sendEvents(key, events));

  constructor(
    private readonly hub: LiveHub,
    runs: RunQueriesService,
    private readonly auth: AuthService,
    private readonly gate: ContainerGate,
    private readonly rows: RunListRows,
    clock: Clock,
    usage: RunUsageReader,
    private readonly doneLately: DoneLatelyService,
    private readonly overviewPush: LivePush,
    private readonly stats: StatsPush,
    backlogLive: BacklogLive,
    private readonly watches: LiveWatches,
  ) {
    this.flows = new LiveFlowRooms(runs, () => this.server);
    this.publisher = new LivePublisher(
      rows,
      clock,
      usage,
      doneLately,
      overviewPush,
      stats,
      this.flows,
      backlogLive,
      watches,
      () => this.server,
    );
  }

  /** A socket needs the session cookie or a personal token, like a request. */
  afterInit(server: Server): void {
    server.use((socket, next) => {
      const { cookie, authorization } = socket.handshake.headers;
      this.auth.check({ cookie, authorization }).then(
        ({ allowed, actor }) => {
          socket.data = { login: actor };
          next(allowed ? undefined : new Error('log in first'));
        },
        () => next(new Error('log in first')),
      );
    });
  }

  onModuleInit(): void {
    this.stop.push(
      this.hub.onChanged((change) => {
        this.batch.push(change);
        this.startBatch();
      }),
    );
    this.stop.push(
      this.hub.onSpend((key) => {
        this.spent.add(key);
        this.startBatch();
      }),
    );
    this.stop.push(
      this.hub.onLog((entry) => {
        if (this.server.sockets.adapter.rooms.has(room(entry.key))) {
          this.server.to(room(entry.key)).emit('log', entry);
        }
      }),
    );
    this.stop.push(this.hub.onEvents((entry) => this.eventWindow.add(entry.key, entry.events)));
    this.stop.push(this.hub.onBacklog((entry) => this.server.emit('backlog', entry)));
    this.stop.push(
      this.hub.onCommandEnded(({ actor, view }) => {
        const entry: LiveCommand = { commandId: view.commandId, part: { view } };
        this.watches.toPerson(actor, 'command', entry);
      }),
    );
    this.stop.push(
      this.hub.onBacklogChanged((change) => {
        this.backlogBatch.push(change);
        this.startBatch();
      }),
    );
    this.stop.push(this.gate.onChange((paused) => this.server.emit('server', { part: { view: { paused } } })));
  }

  async onModuleDestroy(): Promise<void> {
    for (const stop of this.stop) {
      stop();
    }
    clearTimeout(this.batchTimer);
    this.batch = [];
    this.backlogBatch = [];
    this.spent.clear();
    this.flows.clear();
    this.eventWindow.close();
    await Promise.allSettled([...this.work]);
  }

  /** Work the gateway started on its own, which the module waits for when it closes, so none reads the database after it. */
  private track(work: Promise<unknown>): void {
    this.work.add(work);
    void work.then(
      () => this.work.delete(work),
      () => this.work.delete(work),
    );
  }

  handleConnection(client: Socket<ClientToServerEvents, ServerToClientEvents>): Promise<void> {
    const loose = client as unknown as Socket;
    const data = (client.data ?? {}) as { login?: unknown };
    const login = typeof data.login === 'string' ? data.login : null;
    this.watches.connect({ id: client.id, login, emit: (event, payload) => void loose.emit(event, payload) });
    const sent = this.sendFirst(client);
    this.track(sent);
    return sent;
  }

  private async sendFirst(client: Socket<ClientToServerEvents, ServerToClientEvents>): Promise<void> {
    client.emit('server', { part: { view: { paused: this.gate.paused() } } });
    const { view } = await this.rows.read();
    this.publisher.setBaseline(view);
    await this.sendDone(client, view);
  }

  handleDisconnect(client: Socket<ClientToServerEvents, ServerToClientEvents>): void {
    this.overviewPush.forget(client.id);
    this.stats.forget(client.id);
    this.watches.forget(client.id);
  }

  /** The Done lately items to a new socket; the first connect sets what later changes are compared with. */
  private async sendDone(client: Socket<ClientToServerEvents, ServerToClientEvents>, view: RunsView): Promise<void> {
    try {
      const { items, accepted } = await this.doneLately.baseline(view);
      this.publisher.setDoneBaseline(items, accepted);
      client.emit('done', { items });
    } catch (error) {
      this.logger.error(error instanceof Error ? error.message : 'done lately failed');
    }
  }

  @SubscribeMessage('watch')
  async watch(
    @ConnectedSocket() client: Socket<ClientToServerEvents, ServerToClientEvents>,
    @MessageBody(input(Joi.string().min(1).required())) key: string,
  ): Promise<void> {
    for (const name of client.rooms) {
      if (name.startsWith('run:')) {
        await client.leave(name);
      }
    }
    await client.join(room(key));
    await this.flows.watch(client, key);
  }

  /**
   * A socket's Overview query: it is answered at once, and again whenever its answer changes. A null query says the
   * socket shows no Overview any more: it is no longer answered. Any other bad query is refused by the door.
   */
  @SubscribeMessage('overview')
  async overview(
    @ConnectedSocket() client: Socket<ClientToServerEvents, ServerToClientEvents>,
    @MessageBody(input(overviewMessage)) query: { range: OverviewRange; tz: number } | null,
  ): Promise<void> {
    if (query === null) {
      this.overviewPush.forget(client.id);
      return;
    }
    try {
      const { range, tz } = query;
      await this.overviewPush.watch(client, { range, tz }, (await this.rows.read()).view);
    } catch (error) {
      this.logger.error(error instanceof Error ? error.message : 'overview failed');
    }
  }

  /**
   * A socket's Stats query: it is answered at once with the whole report, and again with the parts that change. A null
   * query says the socket shows no Stats any more: it is no longer answered.
   */
  @SubscribeMessage('stats')
  async statsOf(
    @ConnectedSocket() client: Socket<ClientToServerEvents, ServerToClientEvents>,
    @MessageBody(input(statsMessage)) query: { days: number; tz: number } | null,
  ): Promise<void> {
    if (query === null) {
      this.stats.forget(client.id);
      return;
    }
    await this.stats.watch(client, query);
  }

  /**
   * A socket's watch of a read: it is answered at once with the whole view, and again with the parts that change. A null
   * query, or an empty list for `runs` and `step`, says the socket shows the read no more.
   */
  private watchRead(
    client: Socket<ClientToServerEvents, ServerToClientEvents>,
    name: string,
    query: unknown,
  ): Promise<void> {
    this.watches.forget(client.id, name);
    const queries = Array.isArray(query) ? query : query === null ? [] : [query];
    const work = Promise.all(queries.map((each) => this.watches.watch(client.id, name, each))).then(() => undefined);
    this.track(work);
    return work;
  }

  @SubscribeMessage('step')
  watchStep(
    @ConnectedSocket() client: Socket<ClientToServerEvents, ServerToClientEvents>,
    @MessageBody(input(stepWatchMessage)) queries: { key: string; step: string }[],
  ): Promise<void> {
    return this.watchRead(client, 'step', queries);
  }

  @SubscribeMessage('transcript')
  watchTranscript(
    @ConnectedSocket() client: Socket<ClientToServerEvents, ServerToClientEvents>,
    @MessageBody(input(transcriptWatchMessage)) query: { key: string; step: string; attempt: string } | null,
  ): Promise<void> {
    return this.watchRead(client, 'transcript', query);
  }

  @SubscribeMessage('readiness')
  watchReadiness(
    @ConnectedSocket() client: Socket<ClientToServerEvents, ServerToClientEvents>,
    @MessageBody(input(emptyWatchMessage)) query: Record<string, never> | null,
  ): Promise<void> {
    return this.watchRead(client, 'readiness', query);
  }

  @SubscribeMessage('figures')
  watchFigures(
    @ConnectedSocket() client: Socket<ClientToServerEvents, ServerToClientEvents>,
    @MessageBody(input(figuresWatchMessage)) query: { tz: number } | null,
  ): Promise<void> {
    return this.watchRead(client, 'figures', query);
  }

  @SubscribeMessage('signIn')
  watchSignIn(
    @ConnectedSocket() client: Socket<ClientToServerEvents, ServerToClientEvents>,
    @MessageBody(input(signInWatchMessage)) query: { id: string; session: string } | null,
  ): Promise<void> {
    return this.watchRead(client, 'signIn', query);
  }

  @SubscribeMessage('remote')
  watchRemote(
    @ConnectedSocket() client: Socket<ClientToServerEvents, ServerToClientEvents>,
    @MessageBody(input(emptyWatchMessage)) query: Record<string, never> | null,
  ): Promise<void> {
    return this.watchRead(client, 'remote', query);
  }

  @SubscribeMessage('runs')
  watchRuns(
    @ConnectedSocket() client: Socket<ClientToServerEvents, ServerToClientEvents>,
    @MessageBody(input(runsWatchMessage)) queries: unknown[],
  ): Promise<void> {
    return this.watchRead(client, 'runs', queries);
  }

  /**
   * The events a run appended in one window: one `events` message per step to the run room, and the transcript watches
   * of the attempts they belong to take what is new, and the step watches of their steps follow the last seq.
   */
  private sendEvents(key: string, events: StepEvent[]): void {
    const bySeq = [...events].sort((left, right) => left.seq - right.seq);
    const steps = new Map<string, StepEvent[]>();
    for (const event of bySeq) {
      steps.set(event.step, [...(steps.get(event.step) ?? []), event]);
    }
    for (const [step, own] of steps) {
      const part = appendPartOf(own);
      if (part) {
        this.server.to(room(key)).emit('events', { key, step, part } satisfies LiveEvents);
      }
    }
    const attempts = new Set(bySeq.map((event) => `${event.step}\u0000${event.attemptId}`));
    this.track(
      this.watches.refresh('transcript', (query) => {
        const { key: queryKey, step, attempt } = query as { key: string; step: string; attempt: string };
        return queryKey === key && attempts.has(`${step}\u0000${attempt}`);
      }),
    );
    // The step view carries the last seq of its events.
    this.track(
      this.watches.refresh('step', (query) => {
        const { key: queryKey, step } = query as { key: string; step: string };
        return queryKey === key && steps.has(step);
      }),
    );
  }

  /** The one batch timer; a backlog change starts it too, since it can accept a milestone and move Done lately. */
  private startBatch(): void {
    this.batchTimer ??= setTimeout(() => {
      const changes = this.batch;
      const backlogChanges = this.backlogBatch;
      const spent = [...this.spent];
      this.batch = [];
      this.backlogBatch = [];
      this.spent.clear();
      this.batchTimer = undefined;
      markEntered(`live update ${[...new Set([...changes.map((change) => change.key), ...spent])].join(', ')}`);
      this.track(this.publisher.publish({ changes, spent, backlogChanges }));
    }, BATCH_MS);
  }
}
