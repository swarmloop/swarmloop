import { createHash } from 'node:crypto';
import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import type { OverviewRange } from '@contract/api';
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

const OVERVIEW_EVENT = '42["overview",';

/** The `overview` event that answers an `overview` query: the fixture view for the range asked, none for a client that asks no more. */
function overviewAnswer(packet: string): string | null {
  const query = JSON.parse(packet.slice(OVERVIEW_EVENT.length, -1)) as { range: OverviewRange } | null;
  if (query === null) {
    return null;
  }
  return `${OVERVIEW_EVENT}${JSON.stringify({ ...overviewPictureView(), range: query.range })}]`;
}

const RUNS_EVENT = '42["runs",';

/**
 * The `runs` messages that answer a `runs` query list, as live.gateway.ts and the runs watch send them: for each query
 * the whole page, its rows as a list part and the rest of the page as a view part. The server sends no run list on connect.
 */
function runsAnswers(packet: string): string[] {
  const queries = JSON.parse(packet.slice(RUNS_EVENT.length, -1)) as RunsQuery[];
  return queries.map((query) => {
    const { runs, ...page } = runsPage(listedRuns(), query);
    return `42${JSON.stringify(['runs', { query, rows: { items: runs }, page: { view: page } }])}`;
  });
}

/** The packets that answer one a client sent: a Socket.IO connect gets its connect, a ping a pong, an `overview` query the fixture view, a `runs` query list the whole page of each query, any other event none. */
export function answerPackets(packet: string): string[] {
  if (packet.startsWith('40')) {
    return [`40${JSON.stringify({ sid: 'fixture-socket' })}`];
  }
  if (packet.startsWith(RUNS_EVENT)) {
    return runsAnswers(packet);
  }
  const answer = packet.startsWith(OVERVIEW_EVENT) ? overviewAnswer(packet) : packet === '2' ? '3' : null;
  return answer === null ? [] : [answer];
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
  connection.on('error', () => connection.destroy());
}

/** Answers the WebSocket upgrade of the dashboard's live socket, so that its header says live. Every event the page sends is ignored but the `overview` and `runs` queries. */
export function attachSocket(server: Server): void {
  server.on('upgrade', accept);
}
