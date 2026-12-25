import type { OperationReport, StatementRecord } from '../../core/runtime/operation';

/** The most queries a read request sends, and the most a live answer of an ordinary watch sends. */
const READ_BUDGET = 8;
/** The most the run page and the Overview send, and the live answers that show the same. */
const PAGE_BUDGET = 15;
/** The most a change of a run's status sends, with everything it causes. A visit end is judged the same way. */
const STATUS_CHANGE_BUDGET = 20;
/** The most a background pass sends before it changes anything, and what each run or repository it changes adds. */
const PASS_BUDGET = 15;
const PASS_PER_CHANGE = 2;
/**
 * The most the backlog pass sends before it changes anything. It reads each kind of fact once, and with every case
 * active (a green main, waiting runs with held questions, epics on a main move, runs woken from the main wait) that
 * is more kinds than the 15 of another pass.
 */
const BACKLOG_PASS_BUDGET = 25;
/** The most a backlog planner turn sends, which runs in an operation of its own and is not counted to the pass or request that woke it. */
const PLANNER_TURN_BUDGET = 60;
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

/** The most statements a pass sends before it changes anything: the backlog pass has a number of its own. */
function passBudgetOf(name: string): number {
  return name === 'backlog pass' ? BACKLOG_PASS_BUDGET : PASS_BUDGET;
}

/** The most queries an operation may send, or null for one with no number: a request that changes something. */
export function budgetOf(report: Pick<OperationReport, 'kind' | 'name' | 'changed'>): number | null {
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
      return passBudgetOf(report.name) + PASS_PER_CHANGE * report.changed.length;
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
