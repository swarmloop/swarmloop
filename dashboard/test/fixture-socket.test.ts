import { EventEmitter } from 'node:events';
import type { Server } from 'node:http';
import { describe, expect, it } from 'vitest';
import {
  OPEN_PACKET,
  OPCODE,
  acceptKey,
  answerPackets,
  attachSocket,
  broadcast,
  decodeFrames,
  encodeFrame,
} from './fixture-socket';

/** The sample handshake value of RFC 6455, which the server answers with the accept value below. */
const SAMPLE_HANDSHAKE = 'dGhlIHNhbXBsZSBub25jZQ==';

/** A client frame: masked, as RFC 6455 requires of a client. */
function clientFrame(opcode: number, text: string, mask = Buffer.from([1, 2, 3, 4])): Buffer {
  const body = Buffer.from(text).map((byte, index) => byte ^ mask[index % 4]);
  return Buffer.concat([Buffer.from([0x80 | opcode, 0x80 | body.length]), mask, body]);
}

describe('the fixture socket', () => {
  it('answers a handshake key as RFC 6455 does', () => {
    expect(acceptKey(SAMPLE_HANDSHAKE)).toBe('s3pPLMBiTxaQ9kYGzzhZRbK+xOo=');
  });

  it('decodes a masked text frame of a client', () => {
    const { frames, rest } = decodeFrames(clientFrame(OPCODE.text, '40'));
    expect(frames.map((frame) => [frame.opcode, frame.payload.toString()])).toEqual([[OPCODE.text, '40']]);
    expect(rest).toHaveLength(0);
  });

  it('keeps the bytes of a frame that has not fully come', () => {
    const whole = clientFrame(OPCODE.text, 'hello');
    const { frames, rest } = decodeFrames(whole.subarray(0, whole.length - 1));
    expect(frames).toEqual([]);
    expect(rest).toHaveLength(whole.length - 1);
  });

  it('round-trips a server frame of any length up to 64 KiB', () => {
    const text = 'x'.repeat(300);
    const bytes = encodeFrame(OPCODE.text, text);
    const { frames } = decodeFrames(bytes);
    expect(frames[0].payload.toString()).toBe(text);
  });

  it('opens with the Engine.IO open packet and answers a Socket.IO connect with its connect', () => {
    expect(OPEN_PACKET.startsWith('0{')).toBe(true);
    expect(JSON.parse(OPEN_PACKET.slice(1))).toMatchObject({ upgrades: [] });
    expect(answerPackets('40')[0]).toMatch(/^40\{"sid":"[^"]+"\}$/);
  });

  it('sends no run list on connect, as the server does', () => {
    expect(answerPackets('40')).toHaveLength(1);
  });

  it('answers a runs query list with the whole page of each query: its rows and the rest of the page', () => {
    const packets = answerPackets('42["runs",[{"part":"active","q":""},{"part":"done","q":""}]]');
    expect(packets).toHaveLength(2);
    const [event, active] = JSON.parse(packets[0].slice(2)) as [
      string,
      { query: unknown; rows: { items: Array<{ state: string }> }; page: { view: { counts: object } } },
    ];
    expect(event).toBe('runs');
    expect(active.query).toEqual({ part: 'active', q: '' });
    expect(active.rows.items.length).toBeGreaterThan(0);
    expect(active.rows.items.every((run) => run.state !== 'done')).toBe(true);
    expect(active.page.view.counts).toMatchObject({ done: 463, planned: 22 });
    const [, done] = JSON.parse(packets[1].slice(2)) as [string, { rows: { items: Array<{ state: string }> } }];
    expect(done.rows.items.every((run) => run.state === 'done')).toBe(true);
  });

  it('answers an overview query with the fixture view of its range', () => {
    const answer = answerPackets('42["overview",{"range":"day","tz":-60}]')[0] ?? '';
    expect(answer.startsWith('42["overview",')).toBe(true);
    const [event, view] = JSON.parse(answer.slice(2)) as [string, { range: string; milestones: unknown[] }];
    expect(event).toBe('overview');
    expect(view.range).toBe('day');
    expect(view.milestones.length).toBeGreaterThan(0);
  });

  it('answers no overview to a client that asks no more', () => {
    expect(answerPackets('42["overview",null]')).toEqual([]);
  });

  it('answers an overview with an acknowledgement id with its view, then the acknowledgement as answered', () => {
    const [view, ack] = answerPackets('421["overview",{"range":"day","tz":-60}]');
    expect(view.startsWith('42["overview",')).toBe(true);
    expect(ack).toBe('431[{"answered":true}]');
  });

  it('acknowledges a watch the fixture sends no part for as not answered, and a null message as answered', () => {
    expect(answerPackets('420["step",{"key":"run-1","step":"plan"}]')).toEqual(['430[{"answered":false}]']);
    expect(answerPackets('421["overview",null]')).toEqual(['431[{"answered":true}]']);
  });

  it('answers a runs query list with an acknowledgement id, and acknowledges it as answered', () => {
    const packets = answerPackets('421["runs",[{"part":"active","q":""}]]');
    expect(packets).toHaveLength(2);
    expect(JSON.parse(packets[0].slice(2))[0]).toBe('runs');
    expect(packets[1]).toBe('431[{"answered":true}]');
  });

  it('answers a ping with a pong and ignores an event', () => {
    expect(answerPackets('2')).toEqual(['3']);
    expect(answerPackets('42["watch","run-1"]')).toEqual([]);
    expect(answerPackets('42["step",{"key":"run-1","step":"plan"}]')).toEqual([]);
  });

  it('broadcast sends the event to every open connection and none to a closed one', () => {
    class Connection extends EventEmitter {
      written: Array<Buffer | string> = [];
      write(chunk: Buffer | string): boolean {
        this.written.push(chunk);
        return true;
      }
      destroy(): void {
        this.emit('close');
      }
    }
    const server = new EventEmitter();
    attachSocket(server as Server);
    const open = (): Connection => {
      const connection = new Connection();
      server.emit('upgrade', { headers: { 'sec-websocket-key': SAMPLE_HANDSHAKE } }, connection);
      connection.written = [];
      return connection;
    };
    const [first, second, closed] = [open(), open(), open()];
    closed.destroy();

    broadcast('backlog', { backlog: 'shop' });

    for (const connection of [first, second]) {
      const { frames } = decodeFrames(Buffer.concat(connection.written as Buffer[]));
      expect(frames.map((frame) => frame.payload.toString())).toEqual(['42["backlog",{"backlog":"shop"}]']);
    }
    expect(closed.written).toEqual([]);
  });
});
