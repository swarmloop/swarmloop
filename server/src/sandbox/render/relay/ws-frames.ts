import { createHash } from 'crypto';

const HANDSHAKE_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

export const OPCODE = { continuation: 0, text: 1, close: 8, ping: 9, pong: 10 } as const;

/** The Sec-WebSocket-Accept value that answers a client's Sec-WebSocket-Key. */
export function acceptKey(key: string): string {
  return createHash('sha1')
    .update(key + HANDSHAKE_GUID)
    .digest('base64');
}

/** A whole message a client sent. A close carries the code and reason bytes as they came. */
interface ClientMessage {
  type: 'text' | 'close' | 'ping' | 'pong';
  data: Buffer;
}

interface Frame {
  fin: boolean;
  opcode: number;
  payload: Buffer;
}

/** The most bytes of one frame, and of one message made of frames, that a client may send: a CDP command is far smaller. */
const MAX_MESSAGE_BYTES = 64 * 1024 * 1024;
/** The longest header of a frame: 2 bytes, an 8-byte length and a 4-byte mask. */
const MAX_HEADER_BYTES = 14;

/** A client announced or sent more than the decoder keeps. The connection has to end. */
export class FrameTooLarge extends Error {
  constructor() {
    super(`A frame or message is larger than ${MAX_MESSAGE_BYTES} bytes`);
  }
}

/**
 * Reads masked client frames out of a byte stream that arrives in any chunking. It reads a frame's length from its
 * header, so it refuses a frame that is too large before it keeps any of it, and it joins the chunks of one frame once.
 */
export class FrameDecoder {
  private chunks: Buffer[] = [];
  private size = 0;
  private fragments: Buffer[] = [];
  private fragmentBytes = 0;

  /** Adds a chunk and returns the messages it completed, in order. Throws FrameTooLarge for an oversized frame. */
  push(chunk: Buffer): ClientMessage[] {
    this.chunks.push(chunk);
    this.size += chunk.length;
    const messages: ClientMessage[] = [];
    for (let frame = this.nextFrame(); frame; frame = this.nextFrame()) {
      const message = this.join(frame);
      if (message) messages.push(message);
    }
    return messages;
  }

  private join(frame: Frame): ClientMessage | null {
    if (frame.opcode === OPCODE.close) return { type: 'close', data: frame.payload };
    if (frame.opcode === OPCODE.ping) return { type: 'ping', data: frame.payload };
    if (frame.opcode === OPCODE.pong) return { type: 'pong', data: frame.payload };
    this.fragmentBytes += frame.payload.length;
    if (this.fragmentBytes > MAX_MESSAGE_BYTES) throw new FrameTooLarge();
    this.fragments.push(frame.payload);
    if (!frame.fin) return null;
    const data = Buffer.concat(this.fragments);
    this.fragments = [];
    this.fragmentBytes = 0;
    return { type: 'text', data };
  }

  /** The first bytes of the stream, at most `count`, without taking them. */
  private peek(count: number): Buffer {
    const parts: Buffer[] = [];
    let have = 0;
    for (const chunk of this.chunks) {
      if (have >= count) break;
      parts.push(chunk.subarray(0, count - have));
      have += parts[parts.length - 1].length;
    }
    return parts.length === 1 ? parts[0] : Buffer.concat(parts);
  }

  /** Takes the first `count` bytes of the stream. Chunks are joined only when a frame spans more than one. */
  private take(count: number): Buffer {
    const all = this.chunks.length === 1 ? this.chunks[0] : Buffer.concat(this.chunks);
    this.chunks = all.length > count ? [all.subarray(count)] : [];
    this.size = all.length - count;
    return all.subarray(0, count);
  }

  private nextFrame(): Frame | null {
    if (this.size < 2) return null;
    const head = this.peek(MAX_HEADER_BYTES);
    const masked = (head[1] & 0x80) !== 0;
    let length = head[1] & 0x7f;
    let offset = 2;
    if (length === 126) {
      if (head.length < 4) return null;
      length = head.readUInt16BE(2);
      offset = 4;
    } else if (length === 127) {
      if (head.length < 10) return null;
      const long = head.readBigUInt64BE(2);
      if (long > BigInt(MAX_MESSAGE_BYTES)) throw new FrameTooLarge();
      length = Number(long);
      offset = 10;
    }
    if (length > MAX_MESSAGE_BYTES) throw new FrameTooLarge();
    const maskLength = masked ? 4 : 0;
    const total = offset + maskLength + length;
    if (this.size < total) return null;
    const bytes = this.take(total);
    const payload = Buffer.from(bytes.subarray(offset + maskLength));
    if (masked) {
      for (let index = 0; index < payload.length; index += 1) {
        payload[index] ^= bytes[offset + (index % 4)];
      }
    }
    return { fin: (bytes[0] & 0x80) !== 0, opcode: bytes[0] & 0x0f, payload };
  }
}

/** One unmasked, unfragmented server frame. */
export function encodeFrame(opcode: number, payload: Buffer | string = Buffer.alloc(0)): Buffer {
  const body = typeof payload === 'string' ? Buffer.from(payload) : payload;
  let header: Buffer;
  if (body.length < 126) {
    header = Buffer.from([0x80 | opcode, body.length]);
  } else if (body.length < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(body.length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(body.length), 2);
  }
  return Buffer.concat([header, body]);
}
