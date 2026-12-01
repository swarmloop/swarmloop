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

/** Reads masked client frames out of a byte stream that arrives in any chunking. */
export class FrameDecoder {
  private buffer: Buffer = Buffer.alloc(0);
  private fragments: Buffer[] = [];

  /** Adds a chunk and returns the messages it completed, in order. */
  push(chunk: Buffer): ClientMessage[] {
    this.buffer = Buffer.concat([this.buffer, chunk]);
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
    this.fragments.push(frame.payload);
    if (!frame.fin) return null;
    const data = Buffer.concat(this.fragments);
    this.fragments = [];
    return { type: 'text', data };
  }

  private nextFrame(): Frame | null {
    const buffer = this.buffer;
    if (buffer.length < 2) return null;
    const masked = (buffer[1] & 0x80) !== 0;
    let length = buffer[1] & 0x7f;
    let offset = 2;
    if (length === 126) {
      if (buffer.length < 4) return null;
      length = buffer.readUInt16BE(2);
      offset = 4;
    } else if (length === 127) {
      if (buffer.length < 10) return null;
      length = Number(buffer.readBigUInt64BE(2));
      offset = 10;
    }
    const maskLength = masked ? 4 : 0;
    if (buffer.length < offset + maskLength + length) return null;
    const payload = Buffer.from(buffer.subarray(offset + maskLength, offset + maskLength + length));
    if (masked) {
      for (let index = 0; index < payload.length; index += 1) {
        payload[index] ^= buffer[offset + (index % 4)];
      }
    }
    const frame = { fin: (buffer[0] & 0x80) !== 0, opcode: buffer[0] & 0x0f, payload };
    this.buffer = buffer.subarray(offset + maskLength + length);
    return frame;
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
