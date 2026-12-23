import { BadRequestException } from '@nestjs/common';
import type { RunSummary } from '../../../contract/api';
import { filterRuns, nested, type RunsPage, type RunsQuery } from '../../../contract/views/run-list';

/** Top-level runs a `done`, `planned` or `all` page holds. */
const PAGE_SIZE = 20;

type Direction = 'older' | 'newer';

interface PageCursor {
  createdAt: string;
  key: string;
  dir: Direction;
}

function encode(top: RunSummary, dir: Direction): string {
  const cursor: PageCursor = { createdAt: top.createdAt, key: top.key, dir };
  return Buffer.from(JSON.stringify(cursor)).toString('base64url');
}

function decode(value: string): PageCursor {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
    const { createdAt, key, dir } = (parsed ?? {}) as Partial<PageCursor>;
    if (typeof createdAt === 'string' && typeof key === 'string') {
      return { createdAt, key, dir: dir === 'newer' ? 'newer' : 'older' };
    }
  } catch {
    // falls through to the same answer as any other foreign cursor
  }
  throw new BadRequestException('the cursor is not one this list gave');
}

/** The index of the first top after the cursor; a run that left the part is replaced by the first older one. */
function startAfter(tops: RunSummary[], cursor: PageCursor): number {
  const at = tops.findIndex((top) => top.key === cursor.key);
  if (at >= 0) {
    return at + 1;
  }
  const older = tops.findIndex((top) => top.createdAt < cursor.createdAt);
  return older >= 0 ? older : tops.length;
}

/** The tops before the cursor, at most one page; a run that left the part is replaced by the first run not newer than it. */
function rangeBefore(tops: RunSummary[], cursor: PageCursor): [number, number] {
  const at = tops.findIndex((top) => top.key === cursor.key);
  const end = at >= 0 ? at : startAfter(tops, cursor);
  return end > 0 ? [Math.max(0, end - PAGE_SIZE), end] : [0, PAGE_SIZE];
}

/** The tops a page holds: the first page, a page after an older cursor, or the tops before a newer cursor. */
function pageRange(tops: RunSummary[], cursor: string | undefined): [number, number] {
  if (cursor === undefined) return [0, PAGE_SIZE];
  const decoded = decode(cursor);
  if (decoded.dir === 'newer') return rangeBefore(tops, decoded);
  const from = startAfter(tops, decoded);
  return [from, from + PAGE_SIZE];
}

/**
 * One page of the run list: the top-level runs only. `active` and `needs-you` hold them whole, `done`, `planned` and
 * `all` 20 from the cursor. Search and the counts still match a run's subtask rows. With `parent`, the answer is that
 * epic's subtask rows, with no filter and no cursor.
 */
export function pageOf(rows: RunSummary[], query: RunsQuery): RunsPage {
  const { backlog, outcome, ended } = query;
  const { counts } = filterRuns(rows, '', 'all', { backlog, outcome, ended });
  if (query.parent !== undefined) {
    const subtasks = rows.filter((row) => row.parentKey === query.parent);
    return { runs: subtasks, counts, otherMatches: 0, next: null, previous: null };
  }
  const { visible, otherMatches } = filterRuns(rows, query.q, query.part, { backlog, outcome, ended });
  const { tops } = nested(visible);
  if (query.part === 'active' || query.part === 'needs-you') {
    return { runs: tops, counts, otherMatches, next: null, previous: null };
  }
  const [from, to] = pageRange(tops, query.cursor);
  const page = tops.slice(from, to);
  const more = from + page.length < tops.length;
  return {
    runs: page,
    counts,
    otherMatches,
    next: more && page.length > 0 ? encode(page[page.length - 1], 'older') : null,
    previous: from > 0 && page.length > 0 ? encode(page[0], 'newer') : null,
  };
}
