import { createWriteStream, type WriteStream } from 'fs';
import { markedTail } from '../../core/output/run-logs';

/** The lines kept in memory; every line goes to the file. */
const KEEP_LINES = 400;
const TAIL_LINES = 60;
const TAIL_CHARS = 6000;

/** The output of the serve container: the whole of it in a run log file, a window of it in memory. */
export class ServeLog {
  private readonly lines: string[] = [];
  private total = 0;
  private partial = '';
  private readonly file: WriteStream;

  constructor(readonly path: string) {
    this.file = createWriteStream(path, { flags: 'w' });
  }

  add(...added: string[]): void {
    this.lines.push(...added);
    this.total += added.length;
    this.file.write(added.map((line) => `${line}\n`).join(''));
    if (this.lines.length > KEEP_LINES) {
      this.lines.splice(0, this.lines.length - KEEP_LINES);
    }
  }

  /** Takes a chunk of the container's output; a line that is not finished waits for its rest. */
  read(chunk: Buffer): void {
    const parts = (this.partial + chunk.toString('utf8')).split(/\r?\n/);
    this.partial = parts.pop() ?? '';
    this.add(...parts);
  }

  /** The end of the output, marked when lines are left out and where the whole is. */
  tail(): string {
    return markedTail(this.lines, this.total, TAIL_LINES, TAIL_CHARS, this.path);
  }

  /** The end of one command's output, marked the same way; the whole of it is in the file. */
  tailOf(lines: string[]): string {
    return markedTail(lines, lines.length, TAIL_LINES, TAIL_CHARS, this.path);
  }

  async end(): Promise<void> {
    if (this.partial !== '') {
      this.add(this.partial);
      this.partial = '';
    }
    await new Promise<void>((done) => this.file.end(done));
  }
}
