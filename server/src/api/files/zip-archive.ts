import { extname } from 'path';
import { promisify } from 'util';
import { crc32, deflateRaw } from 'zlib';

const deflate = promisify(deflateRaw);

/** One file of an archive: its path inside it, and a read of its bytes, made when the archive reaches it. */
interface ArchiveFile {
  name: string;
  read: () => Promise<Buffer>;
}

const LOCAL_HEADER = 0x04034b50;
const CENTRAL_HEADER = 0x02014b50;
const END_RECORD = 0x06054b50;
const VERSION = 20;
/** Bit 11: the names are UTF-8. */
const UTF8_NAMES = 0x0800;
const STORE = 0;
const DEFLATE = 8;
/** Pictures, videos and zips are packed already: deflating them costs time and saves nothing, so they are stored. */
const PACKED = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.webm', '.mp4', '.zip']);
/** 1980-01-01 00:00, the first moment a zip can name, so the same files always give the same archive. */
const DOS_TIME = 0;
const DOS_DATE = (1 << 5) | 1;

interface Entry {
  name: Buffer;
  method: number;
  crc: number;
  packed: Buffer;
  size: number;
  offset: number;
}

function localHeader(entry: Entry): Buffer {
  const head = Buffer.alloc(30);
  head.writeUInt32LE(LOCAL_HEADER, 0);
  head.writeUInt16LE(VERSION, 4);
  head.writeUInt16LE(UTF8_NAMES, 6);
  head.writeUInt16LE(entry.method, 8);
  head.writeUInt16LE(DOS_TIME, 10);
  head.writeUInt16LE(DOS_DATE, 12);
  head.writeUInt32LE(entry.crc, 14);
  head.writeUInt32LE(entry.packed.length, 18);
  head.writeUInt32LE(entry.size, 22);
  head.writeUInt16LE(entry.name.length, 26);
  return head;
}

function centralHeader(entry: Entry): Buffer {
  const head = Buffer.alloc(46);
  head.writeUInt32LE(CENTRAL_HEADER, 0);
  head.writeUInt16LE(VERSION, 4);
  head.writeUInt16LE(VERSION, 6);
  head.writeUInt16LE(UTF8_NAMES, 8);
  head.writeUInt16LE(entry.method, 10);
  head.writeUInt16LE(DOS_TIME, 12);
  head.writeUInt16LE(DOS_DATE, 14);
  head.writeUInt32LE(entry.crc, 16);
  head.writeUInt32LE(entry.packed.length, 20);
  head.writeUInt32LE(entry.size, 24);
  head.writeUInt16LE(entry.name.length, 28);
  head.writeUInt32LE(entry.offset, 42);
  return head;
}

function endRecord(count: number, size: number, offset: number): Buffer {
  const end = Buffer.alloc(22);
  end.writeUInt32LE(END_RECORD, 0);
  end.writeUInt16LE(count, 8);
  end.writeUInt16LE(count, 10);
  end.writeUInt32LE(size, 12);
  end.writeUInt32LE(offset, 16);
  return end;
}

/**
 * The files as one zip, in pieces: each file is read, packed and sent before the next is read, so only one file is in memory at
 * a time and the event loop is never held. Pictures, videos and zips are stored, the rest deflated, names are UTF-8, and the
 * time is 1980-01-01.
 */
export async function* zipOf(files: readonly ArchiveFile[]): AsyncGenerator<Buffer> {
  const entries: Entry[] = [];
  let offset = 0;
  for (const file of files) {
    const data = await file.read();
    const stored = PACKED.has(extname(file.name).toLowerCase());
    const entry: Entry = {
      name: Buffer.from(file.name, 'utf8'),
      method: stored ? STORE : DEFLATE,
      crc: crc32(data),
      packed: stored ? data : await deflate(data),
      size: data.length,
      offset,
    };
    const local = [localHeader(entry), entry.name, entry.packed];
    offset += local.reduce((sum, part) => sum + part.length, 0);
    entries.push(entry);
    yield* local;
  }
  const central = entries.flatMap((entry) => [centralHeader(entry), entry.name]);
  yield* central;
  yield endRecord(
    entries.length,
    central.reduce((sum, part) => sum + part.length, 0),
    offset,
  );
}
