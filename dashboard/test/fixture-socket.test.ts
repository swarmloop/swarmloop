import { describe, expect, it } from 'vitest';
import type { RunsPage } from '@contract/views/run-list';
import { OPEN_PACKET, OPCODE, acceptKey, answerPackets, decodeFrames, encodeFrame } from './fixture-socket';

/** A client frame: masked, as RFC 6455 requires of a client. */
function clientFrame(opcode: number, text: string, mask = Buffer.from([1, 2, 3, 4])): Buffer {
  const body = Buffer.from(text).map((byte, index) => byte ^ mask[index % 4]);
  return Buffer.concat([Buffer.from([0x80 | opcode, 0x80 | body.length]), mask, body]);
}

describe('the fixture socket', () => {
  it('answers a handshake key as RFC 6455 does', () => {
    expect(acceptKey('dGhlIHNhbXBsZSBub25jZQ==')).toBe('s3pPLMBiTxaQ9kYGzzhZRbK+xOo=');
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

  it('sends the active runs page right after the connect, as the server does on every connect', () => {
    const packets = answerPackets('40');
    expect(packets).toHaveLength(2);
    expect(packets[1].startsWith('42["runs",')).toBe(true);
    const [event, page] = JSON.parse(packets[1].slice(2)) as [string, RunsPage];
    expect(event).toBe('runs');
    expect(page.runs.length).toBeGreaterThan(0);
    expect(page.runs.every((run) => run.state !== 'done')).toBe(true);
    expect(page.counts).toMatchObject({ done: 463, planned: 22 });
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

  it('answers a ping with a pong and ignores an event', () => {
    expect(answerPackets('2')).toEqual(['3']);
    expect(answerPackets('42["watch","run-1"]')).toEqual([]);
    expect(answerPackets('42["step",{"key":"run-1","step":"plan"}]')).toEqual([]);
    expect(answerPackets('42["runs",[{"part":"active","q":""}]]')).toEqual([]);
  });
});
