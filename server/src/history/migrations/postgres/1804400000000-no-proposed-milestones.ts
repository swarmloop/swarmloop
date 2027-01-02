import { randomUUID } from 'crypto';
import type { MigrationInterface, QueryRunner } from 'typeorm';

/** The phases a new flow row names. A migration keeps its own copy of them. */
const PHASES = JSON.stringify(['planning', 'implementation', 'checks', 'code-review', 'ci']);

/** The code of the wait of a planned run, and who it waits on. A migration keeps its own copy of them. */
const NOT_STARTED = 'NOT_STARTED';

interface Proposed {
  id: number;
  backlogId: number;
  number: number;
  title: string;
  goal: string;
  owner: string;
}

interface OwnTask {
  id: number;
  settled: boolean;
  planned: boolean;
}

type Query = <Row = Record<string, unknown>>(sql: string, values?: unknown[]) => Promise<Row[]>;

/** The time now, as the other writes of the server keep it. */
const NOW = `SELECT to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS at`;

/** The milestones that are still proposed, with the owner of their backlog, in the order they are moved in. */
const PROPOSED = `
SELECT m.id, m.backlog_id AS "backlogId", m.number, m.title, m.goal, b.owner
FROM backlog_milestones m JOIN backlogs b ON b.id = m.backlog_id
WHERE m.status = 'proposed'
ORDER BY m.backlog_id, m.number`;

/** The tasks of a milestone: settled when merged or skipped, planned while not started. */
const OWN_TASKS = `
SELECT r.id,
  COALESCE(r.task_status IN ('merged', 'skipped'), false) AS settled,
  (r.state = 'waiting' AND r.state_reason ILIKE '%"code":"${NOT_STARTED}"%') AS planned
FROM runs r
WHERE r.milestone_id = $1
ORDER BY r.position, r.id`;

/** The decisions that still hold for a milestone, oldest first, with who said each. */
const HOLDING_DECISIONS = `
SELECT text, who, said_by AS "saidBy" FROM backlog_decisions
WHERE backlog_id = $1 AND milestone = $2 AND said_by IS NOT NULL AND ended_at IS NULL
ORDER BY id`;

/** What is added at the end of the brief of a task that leaves its milestone: the milestone's number, title and goal, and its decisions. */
interface Decision {
  text: string;
  who: string;
  saidBy: string;
}

function briefEnd(milestone: Proposed, decisions: Decision[]): string {
  const lines = [`Milestone M${milestone.number}: ${milestone.title}`, `Goal: ${milestone.goal}`];
  if (decisions.length > 0) {
    lines.push('Decisions that held for it:');
    for (const decision of decisions) {
      lines.push(`- ${decision.text} (said by ${decision.saidBy === 'person' ? decision.who : 'the planner'})`);
    }
  }
  return lines.join('\n');
}

/** A slug for the item of a milestone with no task: its number and the words of its title. */
function slugOf(milestone: Proposed): string {
  const words = milestone.title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 36)
    .replace(/-+$/g, '');
  return words === '' ? `m${milestone.number}` : `m${milestone.number}-${words}`;
}

async function freeValue(query: Query, sql: string, base: string): Promise<string> {
  let value = base;
  for (let copy = 2; (await query(sql, [value])).length > 0; copy += 1) value = `${base}-${copy}`;
  return value;
}

/** The position after the last backlog item of the backlog. */
async function nextPosition(query: Query, backlogId: number): Promise<number> {
  const [row] = await query<{ top: string }>(
    `SELECT COALESCE(MAX(position), 0) AS top FROM runs WHERE backlog_id = $1 AND milestone_id IS NULL AND task_id IS NOT NULL`,
    [backlogId],
  );
  return Number(row.top) + 1;
}

/** A milestone with no task at all becomes one backlog item with its title and the text of `briefEnd`. */
async function itemOfEmpty(query: Query, milestone: Proposed, text: string, at: string): Promise<void> {
  const slug = await freeValue(
    query,
    `SELECT 1 FROM runs WHERE backlog_id = ${milestone.backlogId} AND task_id = $1`,
    slugOf(milestone),
  );
  const key = await freeValue(query, `SELECT 1 FROM runs WHERE key = $1`, `${slug}-${randomUUID().slice(0, 8)}`);
  const position = await nextPosition(query, milestone.backlogId);
  const reason = JSON.stringify({ code: NOT_STARTED, message: '', on: 'backlog', since: at });
  const [run] = await query<{ id: number }>(
    `INSERT INTO runs (key, status, current_step, runtime, code_host, state, state_reason, created_at, updated_at, started_by,
       backlog_id, task_id, position, title, prompt, projects, attachments_owner)
     VALUES ($1, 'waiting', 'requirements',
       '', '', 'waiting', $3, $4, $4, $5,
       $2, $6, $7, $8, $9, '', $10)
     RETURNING id`,
    [
      key,
      milestone.backlogId,
      reason,
      at,
      milestone.owner,
      slug,
      position,
      milestone.title,
      text,
      `backlog.${milestone.backlogId}.task.${randomUUID()}`,
    ],
  );
  await query(`INSERT INTO flows (run_id, phases, from_step, cause, created_at) VALUES ($1, $2, NULL, NULL, $3)`, [
    run.id,
    PHASES,
    at,
  ]);
}

/** The tasks that have not started leave the milestone as backlog items after the existing ones, with the end added to their briefs. */
async function itemsOfUnstarted(query: Query, milestone: Proposed, ids: number[], text: string): Promise<void> {
  let position = await nextPosition(query, milestone.backlogId);
  for (const id of ids) {
    await query(
      `UPDATE runs SET milestone_id = NULL, position = $2, prompt = COALESCE(prompt, '') || $3 WHERE id = $1`,
      [id, position, `\n\n${text}`],
    );
    position += 1;
  }
  await query(`DELETE FROM run_dependencies WHERE chained AND (run_id = ANY($1) OR depends_on_run_id = ANY($1))`, [
    ids,
  ]);
}

/** Queues the milestone behind the last milestone of its backlog that is active or queued. */
async function queue(query: Query, milestone: Proposed): Promise<void> {
  const [tail] = await query<{ id: number }>(
    `SELECT m.id FROM backlog_milestones m
     WHERE m.backlog_id = $1 AND m.status IN ('active', 'queued')
       AND NOT EXISTS (SELECT 1 FROM backlog_milestones n WHERE n.queued_after_id = m.id AND n.status = 'queued')
     ORDER BY m.number DESC LIMIT 1`,
    [milestone.backlogId],
  );
  await query(`UPDATE backlog_milestones SET status = 'queued', queued_after_id = $2 WHERE id = $1`, [
    milestone.id,
    tail ? tail.id : null,
  ]);
}

async function endDecisions(query: Query, milestone: Proposed, reason: string, at: string): Promise<void> {
  await query(
    `UPDATE backlog_decisions SET ended_at = $3, end_reason = $4
     WHERE backlog_id = $1 AND milestone = $2 AND said_by IS NOT NULL AND ended_at IS NULL`,
    [milestone.backlogId, milestone.number, at, reason],
  );
}

async function move(query: Query, milestone: Proposed, at: string): Promise<void> {
  const tasks = await query<OwnTask>(OWN_TASKS, [milestone.id]);
  const decisions = await query<Decision>(HOLDING_DECISIONS, [milestone.backlogId, milestone.number]);
  const text = briefEnd(milestone, decisions);
  const unstarted = tasks.filter((task) => task.planned && !task.settled).map((task) => Number(task.id));
  if (tasks.length === 0) await itemOfEmpty(query, milestone, text, at);
  else if (unstarted.length > 0) await itemsOfUnstarted(query, milestone, unstarted, text);
  const kept = tasks.filter((task) => !unstarted.includes(Number(task.id)));
  if (kept.some((task) => !task.settled)) {
    await queue(query, milestone);
  } else if (kept.length > 0) {
    await query(`UPDATE backlog_milestones SET status = 'accepted', queued_after_id = NULL WHERE id = $1`, [
      milestone.id,
    ]);
    await endDecisions(query, milestone, 'milestone accepted', at);
  } else {
    await query(`DELETE FROM backlog_requirements WHERE milestone_id = $1`, [milestone.id]);
    await query(`DELETE FROM backlog_milestones WHERE id = $1`, [milestone.id]);
    await endDecisions(query, milestone, 'milestone deleted', at);
  }
  await query(`UPDATE backlogs SET changed_at = $2 WHERE id = $1`, [milestone.backlogId, at]);
}

/**
 * A milestone is never proposed: one that was goes away so that none starts by itself. Its tasks that have not started
 * become backlog items, after the existing ones, each brief ending with the milestone's number, title and goal and the
 * decisions that held for it; a milestone with no task becomes one item with that text. Then a milestone with a task
 * that started and did not finish is queued behind the last one, else one with a merged or skipped task is accepted, else it is deleted.
 * The decisions of an accepted or a deleted one end. A second run finds none proposed and changes nothing.
 */
export class NoProposedMilestones1804400000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    const query: Query = async <Row>(sql: string, values?: unknown[]) =>
      (await queryRunner.query(sql, values)) as Row[];
    const [{ at }] = await query<{ at: string }>(NOW);
    const proposed = await query<Proposed>(PROPOSED);
    for (const milestone of proposed) {
      await move(query, { ...milestone, id: Number(milestone.id), backlogId: Number(milestone.backlogId) }, at);
    }
  }

  async down(): Promise<void> {
    // The items and the statuses are data a person may have changed since; nothing is taken back.
  }
}
