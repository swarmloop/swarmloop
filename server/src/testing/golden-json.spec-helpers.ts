const WIDTH = 120;
const INDENT = '  ';

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

function isObject(value: Json): value is { [key: string]: Json } {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The one-line form of a value, which holds no object, as Prettier prints an array that fits. */
function flat(value: Json): string {
  if (Array.isArray(value)) return value.length === 0 ? '[]' : `[${value.map(flat).join(', ')}]`;
  return JSON.stringify(value);
}

/** An array is broken, whatever its width, when it holds an object: the object always has a line of its own. */
function holdsObject(value: Json): boolean {
  return Array.isArray(value) ? value.some(holdsObject) : isObject(value) && Object.keys(value).length > 0;
}

/** The numbers of an array fill each line as far as it goes, as Prettier fills them. */
function fillNumbers(items: number[], depth: number): string {
  const pad = INDENT.repeat(depth + 1);
  const lines: string[] = [];
  let line = '';
  items.forEach((item, at) => {
    const text = `${item}${at === items.length - 1 ? '' : ','}`;
    if (line !== '' && pad.length + line.length + 1 + text.length > WIDTH) {
      lines.push(line);
      line = text;
    } else {
      line = line === '' ? text : `${line} ${text}`;
    }
  });
  lines.push(line);
  return `[\n${lines.map((text) => `${pad}${text}`).join('\n')}\n${INDENT.repeat(depth)}]`;
}

/** A value printed from the column `column`, where `tail` is what follows it on its last line. */
function print(value: Json, depth: number, column: number, tail: string): string {
  if (Array.isArray(value)) {
    if (value.length === 0) return '[]';
    const oneLine = flat(value);
    if (!holdsObject(value) && column + oneLine.length + tail.length <= WIDTH) return oneLine;
    if (value.every((item) => typeof item === 'number')) return fillNumbers(value, depth);
    const pad = INDENT.repeat(depth + 1);
    const items = value.map((item, at) => {
      const last = at === value.length - 1 ? '' : ',';
      return `${pad}${print(item, depth + 1, pad.length, last)}${last}`;
    });
    return `[\n${items.join('\n')}\n${INDENT.repeat(depth)}]`;
  }
  if (isObject(value)) {
    const keys = Object.keys(value);
    if (keys.length === 0) return '{}';
    const pad = INDENT.repeat(depth + 1);
    const members = keys.map((key, at) => {
      const last = at === keys.length - 1 ? '' : ',';
      const head = `${pad}${JSON.stringify(key)}: `;
      return `${head}${print(value[key], depth + 1, head.length, last)}${last}`;
    });
    return `{\n${members.join('\n')}\n${INDENT.repeat(depth)}}`;
  }
  return JSON.stringify(value);
}

/** The text of a JSON value in the layout Prettier gives a `.json` file (width 120, an object over lines, an array on one line when it fits), so a golden file written by a spec passes Prettier unchanged. */
export function prettierJson(value: unknown): string {
  return `${print(value as Json, 0, 0, '')}\n`;
}
