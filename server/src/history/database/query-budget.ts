import type { OperationKind, OperationReport, StatementRecord } from '../../core/runtime/operation';

/**
 * A number here is a signal that an operation grew, not a requirement.
 * A change that needs more queries while every strict rule holds raises the number in the same change, with a reason
 * that names what the added queries read and why a query already sent does not hold it.
 * The new number is the count measured, with no spare room.
 * The strict rules never move: no query twice with the same values, none once for each item, the same count and rows on
 * the small and the large database, no full read of a growing table, and no read or live change over every run.
 */

/** The most queries a read request sends, and the most a live answer of an ordinary watch sends. */
const READ_BUDGET = 8;
/** The most the run page and the Overview send, and the live answers that show the same. */
const PAGE_BUDGET = 15;
/**
 * The most a change of a run's status sends, with everything it causes. A visit end is judged the same way. It is 22 since
 * the step status writer: a move reads the run's newest rows once, sends one multi-row upsert and at most one delete of the
 * rows a move leaves, and no query it sends is sent again. Those are the two queries the stop measured above the old 20.
 */
const STATUS_CHANGE_BUDGET = 22;
/** The most a background pass sends before it changes anything, and what each run or repository it changes adds. */
const PASS_BUDGET = 15;
const PASS_PER_CHANGE = 2;
/**
 * The most the backlog pass sends before it changes anything. It reads each kind of fact once, and with every case
 * active (a green main, waiting runs with held questions, epics on a main move, runs woken from the main wait) that
 * is more kinds than the 15 of another pass. Its own entry in OWN_BUDGETS adds the checks report and tuning start allowances.
 */
const BACKLOG_PASS_BUDGET = 25;
/** What the backlog pass may send more for each repository the checks report pass looks at. */
const CHECKS_LOOK_BUDGET = 8;
/** What the backlog pass may send more for each checks report it sends. */
const CHECKS_REPORT_BUDGET = 30;
/**
 * What the backlog pass may send more for each tuning task it starts: the start reads the last merged tuning task and the
 * flaky tests recorded since it started, which no look or report of the pass holds at the start.
 */
const TUNING_START_BUDGET = 2;
/**
 * The most a backlog planner turn sends, in an operation of its own that is not counted to the pass or request that woke
 * it. 115 is the count measured on the second turn of the two-turn flow in backlog-planner.e2e.spec, with the old-lines
 * file missing and a line ended between the turns. The turn reads the holding lines and the changed ones by index, the
 * count and newest id of the open old lines (oldDecisionCount), the ended lines by id when a seen line ended
 * (decisionsByIds), and the open old lines when their file is missing (oldDecisions). The holding read leaves out ended
 * and old lines.
 */
const PLANNER_TURN_BUDGET = 115;
/** The most a step sends of its own, besides the status changes and visit ends inside it. */
const STEP_BUDGET = 15;
/** A statement text sent this many times with different values is one query for each item of a list. */
const ITEM_QUERIES = 3;

const PAGE_REQUESTS: readonly string[] = ['GET /runs/:key', 'GET /overview'];
const PAGE_LIVE_ANSWERS: readonly string[] = ['live step', 'live runs', 'live flow', 'live overview'];

/** The operation of the one statement that works the all-time median times out when a run ends merged. */
export const KEPT_MEDIANS_OPERATION = 'kept medians';

/**
 * The operations whose queries follow what a code host answers, so no number fixes them, and the one statement that
 * reads every merged run.
 * CI fails when this list grows: an operation that goes over its budget is changed, not listed.
 */
export const QUERY_BUDGET_EXCEPTIONS: readonly { operation: string; reason: string }[] = [
  {
    operation: 'GET /checkouts/remote',
    reason: 'It reads one checkout for each repository the code host lists, and the host decides how many that are.',
  },
  {
    operation: 'live remote',
    reason: 'It answers with the same repository list as the request, so its size follows what the code host answers.',
  },
  {
    operation: KEPT_MEDIANS_OPERATION,
    reason:
      'Its one statement reads every merged run to work the all-time median times out, once when a run ends merged or a merge is taken back, since a median cannot be added to or taken from.',
  },
];

export type BudgetFinding =
  | { rule: 'over budget'; count: number; limit: number }
  | { rule: 'same query twice'; text: string; count: number }
  | { rule: 'one query per item'; text: string; count: number };

type Counted = Pick<OperationReport, 'kind' | 'name' | 'changed' | 'looked' | 'reported' | 'tuned'>;

/** One operation that has a number of its own, with the reason the number of its kind does not hold it. The others keep theirs. */
export const OWN_BUDGETS: readonly {
  kind: OperationKind;
  name: string;
  reason: string;
  limit(report: Counted): number;
}[] = [
  {
    kind: 'visit end',
    name: 'visit end',
    reason:
      "A visit end of a top-level run sends its own writes as before, and the status writer adds one delete of the step's open row by IDX_step_stats_open, and the run's status follow: one read of the run's newest rows, one multi-row upsert and at most one delete. None of them repeats a query or runs once for each step. Measured at 23 queries on the top-level fixture.",
    limit: () => 23,
  },
  {
    kind: 'request',
    name: 'GET /runs/:key/steps/:step',
    reason:
      "A step page reads the newest status row of its step once, by the run index (latestRows), which decides its live visit (visitLive). No query it sent before reads that row: the visit rows and documents hold finished visits only. Measured at 9 before this change, on a review round of three reviewers with long waits and on the checks step of a run with twelve long waits, and at 10 now. The added queries are the starter's saved settings and, for a running visit, the attempt's call rows by attempt (the model its launch ran on); a reviewer's running visit reuses rows already loaded. It reads the starter's saved settings once, by their login (RunSettings), because the agent a step shows is the one its next launch runs on; the run row and the visit rows hold the copy written at creation, and the settings of a person are in no query the page sent before. A part adds the read of its parent's starter, by primary key.",
    limit: () => 10,
  },
  {
    kind: 'request',
    name: 'GET /runs/:key',
    reason:
      'The run page reads the newest status row of each step once, by the run index (latestRows), for its board, its panel and its reviewer chips, in place of the launch-event and call reads those chips made before. No query it sent before reads that row. Measured at 16 on an epic, whose page holds its subtasks; the other run pages measure at 15 or fewer.',
    limit: () => 16,
  },
  {
    kind: 'request',
    name: 'GET /stats',
    reason:
      'The heaviest answer: a compared period with check returns and a run without a stored title. It reads the first times and the stalls of the window (rows by bucket, which the period statement does not return), the current period, the quarter rows of its days and, once after a start, the earliest quarter, the period before, the stored names of the check commands and the checkouts that resolve their repositories (a check is named by them), the first ten rows and the stored requirements of the listed and dearest run. Each is one statement with its own values; no query repeats another and none is sent for each item.',
    limit: () => 10,
  },
  {
    kind: 'live',
    name: 'live stats',
    reason:
      'The heaviest change: a check return or a run end that also moves the period before. The first times and the stalls are read on every change; the current period, the quarter rows of the days that moved, the period before and the check names are read again only when the change moves them (a run in the window, a check return or a run end), so the held ones add nothing; the first ten rows and the stored requirements of an untitled run are read as before. It also covers the first answer of a new watch, which holds nothing, so after a server start it reads the earliest quarter too, as GET /stats does.',
    limit: () => 10,
  },
  {
    kind: 'pass',
    name: 'backlog pass',
    reason:
      'The pass reads each kind of fact once, and with every case active that is more kinds than 15. A checks report look reads the delivery lists, the baseline, the open tuning task and the finished runs, and a report also reads the last report, the last tuning merge, six kinds of rows of the runs of the report and the flaky tests recorded since the last tuning start, which is more than 2 per change. The start of a tuning task reads the last tuning merge and the flaky tests recorded since that task started, which no look or report of the pass holds at the start, so it adds 2 for each tuning task it starts.',
    limit: (report) =>
      BACKLOG_PASS_BUDGET +
      PASS_PER_CHANGE * report.changed.length +
      CHECKS_LOOK_BUDGET * report.looked.length +
      CHECKS_REPORT_BUDGET * report.reported.length +
      TUNING_START_BUDGET * report.tuned.length,
  },
];

/** The most queries an operation may send, or null for one with no number: a request that changes something. */
export function budgetOf(report: Counted): number | null {
  const own = OWN_BUDGETS.find((entry) => entry.kind === report.kind && entry.name === report.name);
  if (own) return own.limit(report);
  switch (report.kind) {
    case 'request':
      if (!report.name.startsWith('GET ')) return null;
      return PAGE_REQUESTS.includes(report.name) ? PAGE_BUDGET : READ_BUDGET;
    case 'live':
      return PAGE_LIVE_ANSWERS.includes(report.name) ? PAGE_BUDGET : READ_BUDGET;
    case 'status change':
    case 'visit end':
      return STATUS_CHANGE_BUDGET;
    case 'planner turn':
      return PLANNER_TURN_BUDGET;
    case 'pass':
      return PASS_BUDGET + PASS_PER_CHANGE * report.changed.length;
    case 'step':
      return STEP_BUDGET;
  }
}

const TRANSACTION_CONTROL = /^\s*(BEGIN|START TRANSACTION|COMMIT|ROLLBACK|SAVEPOINT|RELEASE SAVEPOINT)\b/i;

/** How often each statement text was sent with each digest of values, counted in one pass over the statements. */
function sentByText(statements: StatementRecord[]): Map<string, Map<string, number>> {
  const groups = new Map<string, Map<string, number>>();
  for (const { text, valuesKey } of statements) {
    const sent = groups.get(text) ?? new Map<string, number>();
    sent.set(valuesKey, (sent.get(valuesKey) ?? 0) + 1);
    groups.set(text, sent);
  }
  return groups;
}

function repeatFindings(statements: StatementRecord[]): BudgetFinding[] {
  const findings: BudgetFinding[] = [];
  for (const [text, sent] of sentByText(statements.filter((one) => !TRANSACTION_CONTROL.test(one.text)))) {
    let total = 0;
    for (const count of sent.values()) {
      total += count;
      if (count > 1) findings.push({ rule: 'same query twice', text, count });
    }
    if (sent.size >= ITEM_QUERIES) findings.push({ rule: 'one query per item', text, count: total });
  }
  return findings;
}

/** What an operation did against its budget and against the two repeat rules. An excepted operation has no findings. */
export function judge(report: OperationReport): BudgetFinding[] {
  if (QUERY_BUDGET_EXCEPTIONS.some((exception) => exception.operation === report.name)) {
    return [];
  }
  const statements = report.statements.filter((one) => !one.judgedApart);
  const limit = budgetOf(report);
  const findings: BudgetFinding[] =
    limit !== null && statements.length > limit ? [{ rule: 'over budget', count: statements.length, limit }] : [];
  return [...findings, ...repeatFindings(statements)];
}
