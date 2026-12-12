import { acceptKey, encodeFrame, FrameDecoder, FrameTooLarge, OPCODE } from './ws-frames';
import { clientFrame } from './ws-frames.spec-helpers';

describe('acceptKey', () => {
  it('answers the key of RFC 6455', () => {
    expect(acceptKey('dGhlIHNhbXBsZSBub25jZQ==')).toBe('s3pPLMBiTxaQ9kYGzzhZRbK+xOo=');
  });
});

describe('FrameDecoder', () => {
  it('unmasks a text frame', () => {
    const messages = new FrameDecoder().push(clientFrame(OPCODE.text, Buffer.from('hello')));
    expect(messages.map((m) => [m.type, m.data.toString()])).toEqual([['text', 'hello']]);
  });

  it('reads a close frame with its code', () => {
    const code = Buffer.alloc(2);
    code.writeUInt16BE(1000);
    const [message] = new FrameDecoder().push(clientFrame(OPCODE.close, code));
    expect(message.type).toBe('close');
    expect(message.data.readUInt16BE(0)).toBe(1000);
  });

  it('reads a ping with its payload', () => {
    const [message] = new FrameDecoder().push(clientFrame(OPCODE.ping, Buffer.from('p')));
    expect([message.type, message.data.toString()]).toEqual(['ping', 'p']);
  });

  it('joins a text frame and its continuation into one message', () => {
    const decoder = new FrameDecoder();
    expect(decoder.push(clientFrame(OPCODE.text, Buffer.from('he'), false))).toEqual([]);
    const messages = decoder.push(clientFrame(OPCODE.continuation, Buffer.from('llo')));
    expect(messages.map((m) => m.data.toString())).toEqual(['hello']);
  });

  it('reads a 16-bit length frame', () => {
    const text = 'a'.repeat(300);
    const [message] = new FrameDecoder().push(clientFrame(OPCODE.text, Buffer.from(text)));
    expect(message.data.toString()).toBe(text);
  });

  it('reads a 64-bit length frame', () => {
    const text = 'b'.repeat(70000);
    const [message] = new FrameDecoder().push(clientFrame(OPCODE.text, Buffer.from(text)));
    expect(message.data.toString()).toBe(text);
  });

  it('waits for the rest of a frame split across chunks', () => {
    const decoder = new FrameDecoder();
    const frame = clientFrame(OPCODE.text, Buffer.from('split'));
    expect(decoder.push(frame.subarray(0, 3))).toEqual([]);
    const messages = decoder.push(frame.subarray(3));
    expect(messages.map((m) => m.data.toString())).toEqual(['split']);
  });

  it('returns two frames of one chunk in order', () => {
    const chunk = Buffer.concat([
      clientFrame(OPCODE.text, Buffer.from('a')),
      clientFrame(OPCODE.text, Buffer.from('b')),
    ]);
    expect(new FrameDecoder().push(chunk).map((m) => m.data.toString())).toEqual(['a', 'b']);
  });
});

describe('FrameDecoder limits', () => {
  function header(length: bigint): Buffer {
    const head = Buffer.alloc(14);
    head[0] = 0x81;
    head[1] = 0x80 | 127;
    head.writeBigUInt64BE(length, 2);
    return head;
  }

  it('refuses a frame that announces more than it keeps, before any of its payload arrives', () => {
    expect(() => new FrameDecoder().push(header(2n ** 40n))).toThrow(FrameTooLarge);
  });

  it('refuses a message whose fragments together are too large', () => {
    const decoder = new FrameDecoder();
    const piece = Buffer.alloc(40 * 1024 * 1024);
    expect(decoder.push(clientFrame(OPCODE.text, piece, false))).toEqual([]);
    expect(() => decoder.push(clientFrame(OPCODE.continuation, piece, false))).toThrow(FrameTooLarge);
  });

  it('reads a frame that arrives in many chunks, and the frame after it', () => {
    const decoder = new FrameDecoder();
    const text = 'c'.repeat(200000);
    const bytes = Buffer.concat([
      clientFrame(OPCODE.text, Buffer.from(text)),
      clientFrame(OPCODE.text, Buffer.from('d')),
    ]);
    const messages = [];
    for (let at = 0; at < bytes.length; at += 4096) messages.push(...decoder.push(bytes.subarray(at, at + 4096)));
    expect(messages.map((m) => m.data.toString().slice(0, 2))).toEqual(['cc', 'd']);
    expect(messages[0].data.length).toBe(200000);
  });
});

describe('encodeFrame', () => {
  it('writes a short unmasked frame', () => {
    expect([...encodeFrame(OPCODE.text, 'hi')]).toEqual([0x81, 2, 104, 105]);
  });

  it('writes 16-bit and 64-bit lengths', () => {
    const medium = encodeFrame(OPCODE.text, 'a'.repeat(300));
    expect([medium[1], medium.readUInt16BE(2), medium.length]).toEqual([126, 300, 304]);
    const large = encodeFrame(OPCODE.text, 'a'.repeat(70000));
    expect([large[1], Number(large.readBigUInt64BE(2)), large.length]).toEqual([127, 70000, 70010]);
  });

  it('writes a pong with the opcode 10', () => {
    expect(encodeFrame(OPCODE.pong, Buffer.from('p'))[0]).toBe(0x8a);
  });
});
