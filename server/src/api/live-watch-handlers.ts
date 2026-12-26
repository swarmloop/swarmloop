import { ConnectedSocket, MessageBody, SubscribeMessage } from '@nestjs/websockets';
import { Socket } from 'socket.io';
import type { ClientToServerEvents, ServerToClientEvents, WatchAck } from '../contract/views/live';
import { input } from '../core/input/pipe';
import type { LiveWatches } from '../live/watch-registry';
import type { WorkOwner } from '../core/runtime/background-work';
import {
  checksWatchMessage,
  emptyWatchMessage,
  figuresWatchMessage,
  runKeyWatchMessage,
  runsWatchMessage,
  signInWatchMessage,
  stepWatchMessage,
  transcriptWatchMessage,
} from './run-inputs';

type LiveSocket = Socket<ClientToServerEvents, ServerToClientEvents>;

/**
 * The watched reads of a socket. Nest finds the handlers through the prototype chain, so the gateway extends this class
 * and gives it the registry and the owner of its background work.
 */
export abstract class LiveWatchHandlers {
  protected abstract readonly watches: LiveWatches;

  /** The owner of the gateway's background work, which the module waits for when it closes. */
  protected abstract readonly work: WorkOwner;

  /**
   * A socket's watch of a read: it is answered at once with the whole view, and again with the parts that change. A null
   * query, or an empty list for `runs` and `step`, says the socket shows the read no more. It is acknowledged as answered
   * when every query sent its part; a null query or an empty list has no query that could go unanswered.
   */
  private watchRead(client: LiveSocket, name: string, query: unknown): Promise<WatchAck> {
    this.watches.forget(client.id, name);
    const queries = Array.isArray(query) ? query : query === null ? [] : [query];
    const work = Promise.all(queries.map((each) => this.watches.watch(client.id, name, each))).then((sent) => ({
      answered: sent.every(Boolean),
    }));
    void this.work.track(work);
    return work;
  }

  @SubscribeMessage('step')
  watchStep(
    @ConnectedSocket() client: LiveSocket,
    @MessageBody(input(stepWatchMessage)) queries: { key: string; step: string }[],
  ): Promise<WatchAck> {
    return this.watchRead(client, 'step', queries);
  }

  @SubscribeMessage('transcript')
  watchTranscript(
    @ConnectedSocket() client: LiveSocket,
    @MessageBody(input(transcriptWatchMessage)) query: { key: string; step: string; attempt: string } | null,
  ): Promise<WatchAck> {
    return this.watchRead(client, 'transcript', query);
  }

  @SubscribeMessage('conversation')
  watchConversation(
    @ConnectedSocket() client: LiveSocket,
    @MessageBody(input(runKeyWatchMessage)) key: string | null,
  ): Promise<WatchAck> {
    return this.watchRead(client, 'conversation', key);
  }

  @SubscribeMessage('brief')
  watchBrief(
    @ConnectedSocket() client: LiveSocket,
    @MessageBody(input(runKeyWatchMessage)) key: string | null,
  ): Promise<WatchAck> {
    return this.watchRead(client, 'brief', key);
  }

  @SubscribeMessage('readiness')
  watchReadiness(
    @ConnectedSocket() client: LiveSocket,
    @MessageBody(input(emptyWatchMessage)) query: Record<string, never> | null,
  ): Promise<WatchAck> {
    return this.watchRead(client, 'readiness', query);
  }

  @SubscribeMessage('figures')
  watchFigures(
    @ConnectedSocket() client: LiveSocket,
    @MessageBody(input(figuresWatchMessage)) query: { tz: number } | null,
  ): Promise<WatchAck> {
    return this.watchRead(client, 'figures', query);
  }

  @SubscribeMessage('checks')
  watchChecks(
    @ConnectedSocket() client: LiveSocket,
    @MessageBody(input(checksWatchMessage)) query: { backlog: string; tz: number } | null,
  ): Promise<WatchAck> {
    return this.watchRead(client, 'checks', query);
  }

  @SubscribeMessage('signIn')
  watchSignIn(
    @ConnectedSocket() client: LiveSocket,
    @MessageBody(input(signInWatchMessage)) query: { id: string; session: string } | null,
  ): Promise<WatchAck> {
    return this.watchRead(client, 'signIn', query);
  }

  @SubscribeMessage('remote')
  watchRemote(
    @ConnectedSocket() client: LiveSocket,
    @MessageBody(input(emptyWatchMessage)) query: Record<string, never> | null,
  ): Promise<WatchAck> {
    return this.watchRead(client, 'remote', query);
  }

  @SubscribeMessage('runs')
  watchRuns(
    @ConnectedSocket() client: LiveSocket,
    @MessageBody(input(runsWatchMessage)) queries: unknown[],
  ): Promise<WatchAck> {
    return this.watchRead(client, 'runs', queries);
  }
}
