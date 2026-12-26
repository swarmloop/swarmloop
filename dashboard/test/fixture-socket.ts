import { createHash } from 'node:crypto';
import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import type { OverviewRange } from '@contract/api';
import type { BacklogFiguresView } from '@contract/backlog/figures';
import { checksView } from './fixtures/checks-fixtures';
import { statsView } from './fixtures/stats-fixtures';
import { listedRuns } from './fixtures/listed-runs';
import { overviewPictureView } from './fixtures/overview-picture';
import { runsPage } from './fixtures/runs-page';
import type { RunsQuery } from '@contract/views/run-list';

const WEBSOCKET_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

export const OPCODE = { text: 1, close: 8, ping: 9, pong: 10 } as const;

export interface Frame {
  opcode: number;
  payload: Buffer;
}

/** The `Sec-WebSocket-Accept` answer to a handshake key. */
export function acceptKey(key: string): string {
  return createHash('sha1').update(`${key}${WEBSOCKET_GUID}`).digest('base64');
}

/** One unmasked frame, as a server sends it. */
export function encodeFrame(opcode: number, payload: Buffer | string): Buffer {
  const body = typeof payload === 'string' ? Buffer.from(payload) : payload;
  const head =
    body.length < 126
      ? Buffer.from([0x80 | opcode, body.length])
      : Buffer.concat([Buffer.from([0x80 | opcode, 126]), Buffer.from([body.length >> 8, body.length & 0xff])]);
  return Buffer.concat([head, body]);
}

/** The whole frames at the start of the bytes (a client masks every frame) and the bytes of a frame still coming. */
export function decodeFrames(bytes: Buffer): { frames: Frame[]; rest: Buffer } {
  const frames: Frame[] = [];
  let at = 0;
  while (bytes.length - at >= 2) {
    const masked = (bytes[at + 1] & 0x80) !== 0;
    let length = bytes[at + 1] & 0x7f;
    let start = at + 2;
    if (length === 126) {
      if (bytes.length - at < 4) {
        break;
      }
      length = bytes.readUInt16BE(at + 2);
      start = at + 4;
    }
    const end = start + (masked ? 4 : 0) + length;
    if (bytes.length < end) {
      break;
    }
    const payload = Buffer.from(bytes.subarray(start + (masked ? 4 : 0), end));
    if (masked) {
      const mask = bytes.subarray(start, start + 4);
      payload.forEach((byte, index) => {
        payload[index] = byte ^ mask[index % 4];
      });
    }
    frames.push({ opcode: bytes[at] & 0x0f, payload });
    at = end;
  }
  return { frames, rest: bytes.subarray(at) };
}

/** The Engine.IO packet a server sends first. */
export const OPEN_PACKET = `0${JSON.stringify({ sid: 'fixture', upgrades: [], pingInterval: 3_600_000, pingTimeout: 3_600_000, maxPayload: 1_000_000 })}`;

/** An EVENT packet a client sent: its name, its arguments, and the id of the acknowledgement it asks for (null when it asks for none). */
interface EventPacket {
  name: string;
  args: unknown[];
  ack: string | null;
}

/** `42`, the optional acknowledgement id, then the JSON array of the event's name and arguments. */
const EVENT_PACKET = /^42(\d*)(\[[\s\S]*\])$/;

function parseEvent(packet: string): EventPacket | null {
  const match = EVENT_PACKET.exec(packet);
  if (match === null) {
    return null;
  }
  const [name, ...args] = JSON.parse(match[2]) as [string, ...unknown[]];
  return { name, args, ack: match[1] === '' ? null : match[1] };
}

/** The `overview` event that answers an `overview` query: the fixture view for the range asked, none for a client that asks no more. */
function overviewAnswer(query: { range: OverviewRange } | null): string | null {
  if (query === null) {
    return null;
  }
  return `42${JSON.stringify(['overview', { ...overviewPictureView(), range: query.range }])}`;
}

/**
 * The `runs` messages that answer a `runs` query list, as live.gateway.ts and the runs watch send them: for each query
 * the whole page, its rows as a list part and the rest of the page as a view part. The server sends no run list on connect.
 */
function runsAnswers(queries: RunsQuery[]): string[] {
  return queries.map((query) => {
    const { runs, ...page } = runsPage(listedRuns(), query);
    return `42${JSON.stringify(['runs', { query, rows: { items: runs }, page: { view: page } }])}`;
  });
}

/** The `checks` message that answers a `checks` query: the whole fixture view for the backlog and time zone asked, none for a client that asks no more. */
function checksAnswer(query: { backlog: string; tz: number } | null): string | null {
  if (query === null) {
    return null;
  }
  return `42${JSON.stringify(['checks', { ...query, part: { view: checksView() } }])}`;
}

/** The `stats` message that answers a `stats` query: the whole fixture report for the days asked, none for a client that asks no more. */
function statsAnswer(query: { days: number } | null): string | null {
  if (query === null) {
    return null;
  }
  return `42${JSON.stringify(['stats', { days: query.days, part: { view: statsView() } }])}`;
}

/** The time zone offset the pages ask their `figures` read in: a part is sent for the read of the same offset. */
let figuresTz = 0;

/** The messages that answer an event: an `overview` query its view, a `runs` query list the whole page of each query, a `checks` query its view, a `stats` query its report; any other event none. */
function partsOf(event: EventPacket): string[] {
  if (event.name === 'runs') {
    return runsAnswers(event.args[0] as RunsQuery[]);
  }
  if (event.name === 'figures' && event.args[0] !== null) {
    figuresTz = (event.args[0] as { tz: number }).tz;
  }
  if (event.name === 'overview') {
    const view = overviewAnswer(event.args[0] as { range: OverviewRange } | null);
    return view === null ? [] : [view];
  }
  if (event.name === 'stats') {
    const view = statsAnswer(event.args[0] as { days: number } | null);
    return view === null ? [] : [view];
  }
  if (event.name === 'checks') {
    const view = checksAnswer(event.args[0] as { backlog: string; tz: number } | null);
    return view === null ? [] : [view];
  }
  return [];
}

/**
 * The acknowledgement of an event that asks for one, as the live gateway sends it: answered when a part was sent for it,
 * or when it asks for none (a null message, or an empty list of runs), and not answered otherwise.
 */
function acknowledgement(event: EventPacket, parts: string[]): string[] {
  if (event.ack === null) {
    return [];
  }
  const [query] = event.args;
  const asksNothing = query === null || (Array.isArray(query) && query.length === 0);
  return [`43${event.ack}${JSON.stringify([{ answered: parts.length > 0 || asksNothing }])}`];
}

/** The packets that answer one a client sent: a Socket.IO connect gets its connect, a ping a pong, an event its parts, and an event that asks for an acknowledgement its acknowledgement. */
export function answerPackets(packet: string): string[] {
  if (packet.startsWith('40')) {
    return [`40${JSON.stringify({ sid: 'fixture-socket' })}`];
  }
  if (packet === '2') {
    return ['3'];
  }
  const event = parseEvent(packet);
  if (event === null) {
    return [];
  }
  const parts = partsOf(event);
  return [...parts, ...acknowledgement(event, parts)];
}

/** The connections that are open: a client that closed or broke is dropped, so a broadcast reaches only live pages. */
const connections = new Set<Duplex>();

/** Sends one event to every open connection, as the server's live socket does for a change a page did not ask for. */
export function broadcast(event: string, payload: unknown): void {
  const frame = encodeFrame(OPCODE.text, `42${JSON.stringify([event, payload])}`);
  for (const connection of connections) connection.write(frame);
}

/** Sends the figures of every backlog as a whole view to the pages that watch them, as the server does when a backlog changes. */
export function broadcastFigures(view: BacklogFiguresView): void {
  broadcast('figures', { tz: figuresTz, part: { view } });
}

function accept(request: IncomingMessage, connection: Duplex): void {
  const key = request.headers['sec-websocket-key'];
  if (typeof key !== 'string') {
    connection.destroy();
    return;
  }
  connection.write(
    `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${acceptKey(key)}\r\n\r\n`,
  );
  connection.write(encodeFrame(OPCODE.text, OPEN_PACKET));
  connections.add(connection);
  connection.on('close', () => connections.delete(connection));
  let pending: Buffer = Buffer.alloc(0);
  connection.on('data', (chunk: Buffer) => {
    const { frames, rest } = decodeFrames(Buffer.concat([pending, chunk]));
    pending = rest;
    for (const frame of frames) {
      if (frame.opcode === OPCODE.close) {
        connection.end(encodeFrame(OPCODE.close, frame.payload));
      } else if (frame.opcode === OPCODE.ping) {
        connection.write(encodeFrame(OPCODE.pong, frame.payload));
      } else if (frame.opcode === OPCODE.text) {
        for (const answer of answerPackets(frame.payload.toString())) {
          connection.write(encodeFrame(OPCODE.text, answer));
        }
      }
    }
  });
  connection.on('error', () => {
    connections.delete(connection);
    connection.destroy();
  });
}

/** Answers the WebSocket upgrade of the dashboard's live socket, so that its header says live. Every event the page sends is ignored but the `overview` and `runs` queries, which it answers, and every event that asks for an acknowledgement, which it acknowledges. */
export function attachSocket(server: Server): void {
  server.on('upgrade', accept);
}
