import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Every run gets the one of five states its row gives: working, waiting, stopped, done or failed, with the record of
 * what it waits on. The columns read are the status, the stored reason and the merge outcome. Everything this migration
 * matches is a literal copy made at the time of writing, so changing the state rules elsewhere cannot change what
 * these rows get.
 */

type On = 'run' | 'planner' | 'person' | 'merge' | 'outside' | 'place';

/** What each code that ends a run in a wait waits on. */
const WAITS_ON: Readonly<Record<string, On>> = {
  RUNTIME_LIMIT: 'outside',
  HOST_UNAVAILABLE: 'outside',
  CI_NOT_STARTED: 'outside',
  DOCKER_UNAVAILABLE: 'outside',
  DISK_LOW: 'outside',
  GIT_AUTH: 'outside',
  AGENT_PLACE: 'place',
  SERVER_PAUSE: 'place',
  QUEUED: 'place',
  ASKS_PLANNER: 'planner',
  SAME_INPUT: 'planner',
  WAITS_FOR_MAIN: 'run',
  SUBTASKS_RUNNING: 'run',
  SUBTASK_WAITING: 'run',
  READY_TO_MERGE: 'merge',
  MERGE_WATCH_UNAVAILABLE: 'merge',
  MERGE_WATCH_STOPPED: 'merge',
  SUBTASK_BLOCKED: 'person',
  GIT_RULES: 'person',
  REBASE_CONFLICT: 'person',
  PARENT_TREE_CONFLICT: 'person',
  BRANCH_IN_USE: 'person',
  BRANCH_DIVERGED: 'person',
  PIPELINE_UNFIXED: 'person',
  CI_NOT_RUN: 'person',
  TEST_FLAKY: 'person',
  CI_LOG_UNAVAILABLE: 'person',
  CI_TIMEOUT: 'person',
  STALLED: 'person',
  RETURNED: 'person',
  NEEDS_ANSWERS: 'person',
  LOOP_LIMIT: 'person',
  DID_NOT_FIT: 'person',
  SPEND_LIMIT: 'person',
};

const STOPPED_WORDS = (by?: string): string =>
  `Stopped by ${by ?? 'a person'}. Only a person's Resume starts it again. Commits, pushes and merge requests stay: Stop is not a rollback.`;

interface Row {
  id: number;
  status: string;
  state_reason: string | null;
  merge_outcome: string | null;
}

type Reason = { code: string; message: string; on?: On; by?: string } & Record<string, unknown>;

interface Five {
  state: string;
  reason: Reason | null;
}

function readReason(text: string | null): Reason | null {
  if (!text) return null;
  try {
    const parsed = JSON.parse(text) as Partial<Reason>;
    if (typeof parsed.code !== 'string') return null;
    const on = parsed.on ?? WAITS_ON[parsed.code];
    return { ...parsed, code: parsed.code, message: String(parsed.message ?? ''), ...(on ? { on } : {}) };
  } catch {
    return null;
  }
}

function hasOutcome(text: string | null): boolean {
  try {
    const parsed = JSON.parse(text ?? 'null') as Record<string, unknown> | null;
    return parsed !== null && ('merged' in parsed || 'closed' in parsed);
  } catch {
    return false;
  }
}

function stopped(stored: Reason | null): Five {
  const by = typeof stored?.by === 'string' ? stored.by : undefined;
  return { state: 'stopped', reason: { ...stored, code: 'STOPPED', message: STOPPED_WORDS(by) } };
}

function running(stored: Reason | null): Five {
  if (stored && WAITS_ON[stored.code] === 'place') return { state: 'waiting', reason: stored };
  return { state: 'working', reason: stored?.code === 'RECOVERING' ? stored : null };
}

function blocked(stored: Reason | null): Five {
  const code = stored?.code ?? 'BLOCKED';
  if (code === 'STOPPED') return stopped(stored);
  const reason = stored ?? { code, message: 'blocked' };
  return { state: WAITS_ON[code] ? 'waiting' : 'failed', reason };
}

function done(row: Row, stored: Reason | null): Five {
  if (hasOutcome(row.merge_outcome)) return { state: 'done', reason: stored };
  const reason = stored ?? { code: 'READY_TO_MERGE', message: 'Ready to merge' };
  return { state: 'waiting', reason: { ...reason, on: 'merge' } };
}

function waiting(stored: Reason | null): Five {
  return { state: 'waiting', reason: stored && WAITS_ON[stored.code] ? stored : null };
}

function fiveOf(row: Row): Five {
  const stored = readReason(row.state_reason);
  if (stored?.code === 'SKIPPED') return { state: 'done', reason: stored };
  switch (row.status) {
    case 'running':
      return running(stored);
    case 'done':
      return done(row, stored);
    case 'blocked':
      return blocked(stored);
    case 'stopped':
      return stopped(stored);
    case 'failed':
      return stored?.code === 'STOPPED' ? stopped(stored) : { state: 'failed', reason: stored };
    default:
      return waiting(stored);
  }
}

export class RunStateFive1798150000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    const rows = (await queryRunner.query(`SELECT id, status, state_reason, merge_outcome FROM runs`)) as Row[];
    for (const row of rows) {
      const five = fiveOf(row);
      await queryRunner.query(`UPDATE runs SET state = ?, state_reason = ? WHERE id = ?`, [
        five.state,
        five.reason ? JSON.stringify(five.reason) : null,
        row.id,
      ]);
    }
  }

  async down(): Promise<void> {
    // A row read here cannot be told apart from one that stored the same state, so nothing is restored.
  }
}
