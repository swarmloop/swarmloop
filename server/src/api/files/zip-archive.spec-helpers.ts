import { crc32, inflateRawSync } from 'zlib';

/** One file read back from a zip: its name, inflated bytes, and whether the crc it records is the bytes' own. */
export interface ReadFile {
  name: string;
  data: Buffer;
  crcMatches: boolean;
}

/** Reads a zip through its central directory, as an unzip tool does: a stored entry as it is, a deflated one inflated. */
export function unzip(archive: Buffer): ReadFile[] {
  const end = archive.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const count = archive.readUInt16LE(end + 10);
  let at = archive.readUInt32LE(end + 16);
  const files: ReadFile[] = [];
  for (let n = 0; n < count; n += 1) {
    const method = archive.readUInt16LE(at + 10);
    const crc = archive.readUInt32LE(at + 16);
    const packed = archive.readUInt32LE(at + 20);
    const nameLength = archive.readUInt16LE(at + 28);
    const local = archive.readUInt32LE(at + 42);
    const name = archive.subarray(at + 46, at + 46 + nameLength).toString('utf8');
    const start = local + 30 + archive.readUInt16LE(local + 26) + archive.readUInt16LE(local + 28);
    const stored = archive.subarray(start, start + packed);
    const data = method === 0 ? stored : inflateRawSync(stored);
    files.push({ name, data, crcMatches: crc32(data) === crc });
    at += 46 + nameLength + archive.readUInt16LE(at + 30) + archive.readUInt16LE(at + 32);
  }
  return files;
}

/** Every piece of a zip, joined. */
export async function bytesOf(pieces: AsyncIterable<Buffer>): Promise<Buffer> {
  const parts: Buffer[] = [];
  for await (const piece of pieces) parts.push(piece);
  return Buffer.concat(parts);
}
