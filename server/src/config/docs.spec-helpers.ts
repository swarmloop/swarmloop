import { posix } from 'path';

/** The files a link may point to, by path from the repository root, with `/` as the separator. */
export interface DocFiles {
  exists(path: string): boolean;
  read(path: string): string;
}

interface ProseLine {
  number: number;
  text: string;
}

/** The lines of a markdown text that lie outside fenced code blocks, with their line numbers. */
function proseLines(text: string): ProseLine[] {
  const lines: ProseLine[] = [];
  let fence: string | undefined;
  text.split('\n').forEach((raw, index) => {
    const marker = /^\s*(`{3,}|~{3,})/.exec(raw)?.[1];
    if (marker) {
      if (fence === undefined) {
        fence = marker[0];
      } else if (fence === marker[0]) {
        fence = undefined;
      }
    } else if (fence === undefined) {
      lines.push({ number: index + 1, text: raw });
    }
  });
  return lines;
}

function show(value: string): string {
  return value === '' ? 'empty' : `\`${value}\``;
}

/** The default a settings table cell says: a backticked value, or `empty` for an empty default. */
function cellDefault(cell: string): string | undefined {
  const quoted = /^`([^`]*)`$/.exec(cell);
  if (quoted) {
    return quoted[1];
  }
  return cell.startsWith('empty') ? '' : undefined;
}

/**
 * Compares the settings table of a page with `defaults.env`: a row is a table line whose first cell is one backticked
 * setting name. Every problem is `<file>:<line>: <what is wrong>`.
 */
export function settingsTableProblems(defaults: Record<string, string>, file: string, text: string): string[] {
  const problems: string[] = [];
  const rows = new Set<string>();
  let firstRow = 1;
  for (const { number, text: line } of proseLines(text)) {
    const trimmed = line.trim();
    const cells = trimmed.startsWith('|')
      ? trimmed
          .slice(1)
          .split('|')
          .map((cell) => cell.trim())
      : [];
    const name = /^`([A-Z][A-Z0-9_]*)`$/.exec(cells[0] ?? '')?.[1];
    if (name === undefined) {
      continue;
    }
    firstRow = rows.size === 0 ? number : firstRow;
    const shown = cellDefault(cells[1] ?? '');
    if (rows.has(name)) {
      problems.push(`${file}:${number}: ${name} has a second row`);
    } else if (!(name in defaults)) {
      problems.push(`${file}:${number}: ${name} is not a setting of defaults.env`);
    } else if (shown === undefined) {
      problems.push(`${file}:${number}: ${name} has a default that is neither a backticked value nor empty`);
    } else if (shown !== defaults[name]) {
      problems.push(
        `${file}:${number}: ${name} has the default ${show(shown)} but defaults.env has ${show(defaults[name])}`,
      );
    }
    rows.add(name);
  }
  for (const name of Object.keys(defaults).filter((candidate) => !rows.has(candidate))) {
    problems.push(`${file}:${firstRow}: ${name} has no row in the settings table`);
  }
  return problems;
}

/** The id GitHub gives a heading: lowercase, only letters, numbers, marks, `_`, `-` and spaces kept, spaces as `-`. */
function slug(heading: string): string {
  return heading
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}_\- ]/gu, '')
    .replace(/ /g, '-');
}

/** The ids of every heading of a markdown text, as GitHub forms them: a repeated id gets `-1`, `-2`. */
export function headingIds(text: string): string[] {
  const used = new Map<string, number>();
  const ids: string[] = [];
  for (const { text: line } of proseLines(text)) {
    const heading = /^ {0,3}#{1,6}[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/.exec(line)?.[1];
    if (heading !== undefined) {
      const base = slug(heading);
      const count = used.get(base) ?? 0;
      used.set(base, count + 1);
      ids.push(count === 0 ? base : `${base}-${count}`);
    }
  }
  return ids;
}

const INLINE_LINK = /\[(?:[^\]\\]|\\.)*\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g;

function targetProblem(file: string, target: string, files: DocFiles): string | undefined {
  if (/^[a-z][a-z0-9+.-]*:/i.test(target)) {
    return undefined;
  }
  const hash = target.indexOf('#');
  const path = hash < 0 ? target : target.slice(0, hash);
  const anchor = hash < 0 ? '' : target.slice(hash + 1);
  const resolved = path === '' ? file : posix.normalize(posix.join(posix.dirname(file), decodeURI(path)));
  if (!files.exists(resolved)) {
    return `link to ${path} points to no file`;
  }
  if (anchor === '' || !resolved.endsWith('.md')) {
    return undefined;
  }
  const known = headingIds(files.read(resolved)).includes(decodeURIComponent(anchor).toLowerCase());
  return known ? undefined : `link to ${target} names no heading of ${resolved}`;
}

/**
 * Checks every inline link and image of a markdown text outside code: a relative target names an existing file, and its
 * `#anchor` names a heading of that file. Every problem is `<file>:<line>: <what is wrong>`.
 */
export function linkProblems(file: string, text: string, files: DocFiles): string[] {
  const problems: string[] = [];
  for (const { number, text: line } of proseLines(text)) {
    for (const match of line.replace(/`[^`]*`/g, '').matchAll(INLINE_LINK)) {
      const problem = targetProblem(file, match[1], files);
      if (problem) {
        problems.push(`${file}:${number}: ${problem}`);
      }
    }
  }
  return problems;
}
