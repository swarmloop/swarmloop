import { Injectable } from '@nestjs/common';
import type { OverviewRange, OverviewView, RunsView } from '../../contract/api';
import { OverviewService } from './overview.service';

/** What a socket is asked: the range and the viewer's time-zone offset. */
export interface OverviewQuery {
  range: OverviewRange;
  tz: number;
}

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

const queryKey = ({ range, tz }: OverviewQuery): string => `${range}|${tz}`;

/** Each socket's Overview query and the answer last sent it, so a change sends an answer only to the sockets it changed for. */
@Injectable()
export class LivePush {
  private readonly watching = new Map<string, Watching>();

  constructor(private readonly overview: OverviewService) {}

  /** Records the socket's query, in place of an earlier one, and sends it the answer at once. */
  async watch(socket: OverviewSocket, query: OverviewQuery, view: RunsView): Promise<void> {
    const watching: Watching = { socket, query, sent: undefined };
    this.watching.set(socket.id, watching);
    const answer = await this.overview.answer(view, query.range, query.tz);
    // The socket left, or asked again, while the answer was worked out.
    if (this.watching.get(socket.id) === watching) {
      this.send(watching, answer);
    }
  }

  /** Answers each distinct query once and sends it to the sockets whose answer differs from the one they last got. */
  async refresh(view: RunsView): Promise<void> {
    const groups = new Map<string, Watching[]>();
    for (const watching of this.watching.values()) {
      const key = queryKey(watching.query);
      groups.set(key, [...(groups.get(key) ?? []), watching]);
    }
    for (const [first] of groups.values()) {
      const answer = await this.overview.answer(view, first.query.range, first.query.tz);
      for (const watching of groups.get(queryKey(first.query)) ?? []) {
        if (this.watching.get(watching.socket.id) === watching) {
          this.send(watching, answer);
        }
      }
    }
  }

  /** The socket left: it is no longer answered. */
  forget(socketId: string): void {
    this.watching.delete(socketId);
  }

  private send(watching: Watching, answer: OverviewView): void {
    const json = JSON.stringify(answer);
    if (json !== watching.sent) {
      watching.sent = json;
      watching.socket.emit('overview', answer);
    }
  }
}
