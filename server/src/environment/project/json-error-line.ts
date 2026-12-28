/** Where the scan stopped: the offset of the first character that strict JSON does not allow there. */
class Stop extends Error {
  constructor(readonly offset: number) {
    super('not strict JSON');
  }
}

const SPACE = /[ \t\n\r]*/y;
const NUMBER = /-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?/y;
const LITERAL = /true|false|null/y;
const ESCAPE = /["\\/bfnrt]|u[0-9a-fA-F]{4}/y;

/**
 * The 1-based line of the first place where `text` is not strict JSON, or null when the whole text is strict JSON.
 * Strict JSON has no comments, no trailing commas and no single quotes.
 */
export function jsonErrorLine(text: string): number | null {
  try {
    new StrictJsonScan(text).document();
    return null;
  } catch (error) {
    if (error instanceof Stop) {
      return text.slice(0, error.offset).split('\n').length;
    }
    throw error;
  }
}

/** A recursive-descent check of the JSON grammar that stops at the first character it does not expect. */
class StrictJsonScan {
  private at = 0;

  constructor(private readonly text: string) {}

  document(): void {
    this.value();
    this.space();
    if (this.at < this.text.length) {
      this.stop();
    }
  }

  private value(): void {
    this.space();
    const first = this.text[this.at];
    if (first === '{') {
      this.object();
    } else if (first === '[') {
      this.array();
    } else if (first === '"') {
      this.string();
    } else if (!this.match(NUMBER) && !this.match(LITERAL)) {
      this.stop();
    }
  }

  private object(): void {
    this.at += 1;
    this.space();
    if (this.eat('}')) {
      return;
    }
    do {
      this.space();
      if (this.text[this.at] !== '"') {
        this.stop();
      }
      this.string();
      this.space();
      if (!this.eat(':')) {
        this.stop();
      }
      this.value();
      this.space();
    } while (this.eat(','));
    if (!this.eat('}')) {
      this.stop();
    }
  }

  private array(): void {
    this.at += 1;
    this.space();
    if (this.eat(']')) {
      return;
    }
    do {
      this.value();
      this.space();
    } while (this.eat(','));
    if (!this.eat(']')) {
      this.stop();
    }
  }

  private string(): void {
    this.at += 1;
    while (this.at < this.text.length) {
      const ch = this.text[this.at];
      if (ch === '"') {
        this.at += 1;
        return;
      }
      if (ch === '\\') {
        this.at += 1;
        if (!this.match(ESCAPE)) {
          this.stop();
        }
      } else if (ch < ' ') {
        this.stop();
      } else {
        this.at += 1;
      }
    }
    this.stop();
  }

  private space(): void {
    this.match(SPACE);
  }

  private match(pattern: RegExp): boolean {
    pattern.lastIndex = this.at;
    const found = pattern.exec(this.text);
    if (!found) {
      return false;
    }
    this.at += found[0].length;
    return true;
  }

  private eat(ch: string): boolean {
    if (this.text[this.at] !== ch) {
      return false;
    }
    this.at += 1;
    return true;
  }

  private stop(): never {
    throw new Stop(this.at);
  }
}
