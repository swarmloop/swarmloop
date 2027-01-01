import type { OperationKind, OperationReport, StatementRecord } from '../../core/runtime/operation';
import { budgetOf, judge, KEPT_MEDIANS_OPERATION, OWN_BUDGETS, QUERY_BUDGET_EXCEPTIONS } from './query-budget';

function sent(text: string, valuesKey = 'v', judgedApart = false): StatementRecord {
  return { text, valuesKey, rows: 1, judgedApart };
}

function distinct(count: number, text = 'SELECT 1'): StatementRecord[] {
  return Array.from({ length: count }, (_, index) => sent(`${text} /* ${index} */`));
}

function report(
  kind: OperationKind,
  name: string,
  statements: StatementRecord[],
  changed: string[] = [],
  looked: string[] = [],
  reported: string[] = [],
  tuned: string[] = [],
) {
  return { kind, name, statements, changed, looked, reported, tuned } satisfies OperationReport;
}

describe('budgetOf', () => {
  it('gives a GET request 8, the run page 16, and the Overview 15', () => {
    expect(budgetOf(report('request', 'GET /settings', []))).toBe(8);
    expect(budgetOf(report('request', 'GET /runs/:key', []))).toBe(16);
    expect(budgetOf(report('request', 'GET /overview', []))).toBe(15);
  });

  it('gives no number to a request that is not a GET', () => {
    expect(budgetOf(report('request', 'POST /runs', []))).toBeNull();
  });

  it('gives a live answer 8, and the step, runs and Overview answers 15', () => {
    expect(budgetOf(report('live', 'live brief', []))).toBe(8);
    for (const name of ['live step', 'live runs', 'live flow', 'live overview']) {
      expect(budgetOf(report('live', name, []))).toBe(15);
    }
  });

  it('gives a status change and a visit end 20, and a step 15', () => {
    expect(budgetOf(report('status change', 'status change', []))).toBe(22);
    expect(budgetOf(report('visit end', 'visit end', []))).toBe(23);
    expect(budgetOf(report('step', 'step plan', []))).toBe(15);
  });

  it('gives a planner turn 115, judged like every other operation', () => {
    expect(budgetOf(report('planner turn', 'planner turn', []))).toBe(115);
  });

  it('gives a pass 15 and 2 more for each run or repository it changed', () => {
    expect(budgetOf(report('pass', 'reconciler pass', []))).toBe(15);
    expect(budgetOf(report('pass', 'reconciler pass', [], ['a', 'b', 'c']))).toBe(21);
  });

  it('gives the backlog pass 25 and 2 more for each run or repository it changed', () => {
    expect(budgetOf(report('pass', 'backlog pass', []))).toBe(25);
    expect(budgetOf(report('pass', 'backlog pass', [], ['a', 'b', 'c']))).toBe(31);
  });

  it('gives the backlog pass 8 more for each repository looked at and 30 for each report sent', () => {
    expect(budgetOf(report('pass', 'backlog pass', [], [], ['1 web']))).toBe(33);
    expect(budgetOf(report('pass', 'backlog pass', [], [], [], ['checks-report:web:runs:r5']))).toBe(55);
    expect(budgetOf(report('pass', 'backlog pass', [], ['a'], ['1 web', '1 api'], ['checks-report:web:runs:r5']))).toBe(
      73,
    );
  });

  it('gives the backlog pass 2 more for each tuning task it starts', () => {
    expect(budgetOf(report('pass', 'backlog pass', [], [], [], [], ['tune-1']))).toBe(27);
  });

  it('holds the number of its own for the backlog pass only', () => {
    expect(budgetOf(report('pass', 'reconciler pass', [], ['a'], ['1 web', '1 api'], ['key']))).toBe(17);
    expect(budgetOf(report('status change', 'backlog pass', [], [], ['1 web'], ['key']))).toBe(22);
  });
});

describe('OWN_BUDGETS', () => {
  it('names the operation of every entry and gives each a reason', () => {
    for (const entry of OWN_BUDGETS) {
      expect(entry.name).not.toBe('');
      expect(entry.reason.trim()).not.toBe('');
    }
  });
});

describe('judge', () => {
  it('finds an operation over its budget with its count and limit', () => {
    expect(judge(report('request', 'GET /settings', distinct(9)))).toEqual([
      { rule: 'over budget', count: 9, limit: 8 },
    ]);
    expect(judge(report('request', 'GET /settings', distinct(8)))).toEqual([]);
  });

  it('counts the transaction control statements to the budget', () => {
    const statements = [sent('BEGIN'), ...distinct(7), sent('COMMIT')];
    expect(judge(report('request', 'GET /settings', statements))).toEqual([
      { rule: 'over budget', count: 9, limit: 8 },
    ]);
  });

  it('finds the same query with the same values sent twice', () => {
    const statements = [sent('SELECT * FROM runs WHERE id = $1', 'a'), sent('SELECT * FROM runs WHERE id = $1', 'a')];
    expect(judge(report('request', 'GET /settings', statements))).toEqual([
      { rule: 'same query twice', text: 'SELECT * FROM runs WHERE id = $1', count: 2 },
    ]);
  });

  it('finds one query for each item when a text is sent with 3 different values', () => {
    const text = 'SELECT * FROM runs WHERE id = $1';
    const two = [sent(text, 'a'), sent(text, 'b')];
    expect(judge(report('request', 'GET /settings', two))).toEqual([]);
    expect(judge(report('request', 'GET /settings', [...two, sent(text, 'c')]))).toEqual([
      { rule: 'one query per item', text, count: 3 },
    ]);
  });

  it('judges a request that is not a GET only by the two repeat rules', () => {
    expect(judge(report('request', 'POST /runs', distinct(30)))).toEqual([]);
    const twice = [sent('INSERT INTO runs', 'a'), sent('INSERT INTO runs', 'a')];
    expect(judge(report('request', 'POST /runs', twice))).toHaveLength(1);
  });

  it('lets a pass send 2 more for each run it changed', () => {
    expect(judge(report('pass', 'reconciler pass', distinct(17)))).toHaveLength(1);
    expect(judge(report('pass', 'reconciler pass', distinct(17), ['run-a']))).toEqual([]);
  });

  it('finds the reconciler pass over its 15 and lets the backlog pass send 25', () => {
    expect(judge(report('pass', 'reconciler pass', distinct(16)))).toEqual([
      { rule: 'over budget', count: 16, limit: 15 },
    ]);
    expect(judge(report('pass', 'backlog pass', distinct(25)))).toEqual([]);
    expect(judge(report('pass', 'backlog pass', distinct(26)))).toEqual([
      { rule: 'over budget', count: 26, limit: 25 },
    ]);
  });

  it('finds the backlog pass over its raised number and not at it', () => {
    const raised = (statements: StatementRecord[]) =>
      report('pass', 'backlog pass', statements, ['a'], ['1 web', '1 api'], ['key']);
    expect(judge(raised(distinct(73)))).toEqual([]);
    expect(judge(raised(distinct(74)))).toEqual([{ rule: 'over budget', count: 74, limit: 73 }]);
  });

  it('judges the backlog pass within its raised number by the repeat rules still', () => {
    const text = 'SELECT * FROM runs WHERE id = $1';
    const raised = (statements: StatementRecord[]) =>
      report('pass', 'backlog pass', statements, [], ['1 web'], ['key']);
    expect(judge(raised([sent(text, 'a'), sent(text, 'a')]))).toEqual([{ rule: 'same query twice', text, count: 2 }]);
    expect(judge(raised([sent(text, 'a'), sent(text, 'b'), sent(text, 'c')]))).toEqual([
      { rule: 'one query per item', text, count: 3 },
    ]);
  });

  it('finds a planner turn over its 115 and not at it', () => {
    expect(judge(report('planner turn', 'planner turn', distinct(115)))).toEqual([]);
    expect(judge(report('planner turn', 'planner turn', distinct(116)))).toEqual([
      { rule: 'over budget', count: 116, limit: 115 },
    ]);
  });

  it('leaves out what a nested status change sent, which has its own budget', () => {
    const statements = [...distinct(15), ...distinct(10).map((one) => ({ ...one, judgedApart: true }))];
    expect(judge(report('pass', 'reconciler pass', statements))).toEqual([]);
  });

  it('gives two transactions no repeat finding', () => {
    const statements = [sent('BEGIN'), sent('COMMIT'), sent('BEGIN'), sent('COMMIT')];
    expect(judge(report('request', 'POST /runs', statements))).toEqual([]);
  });

  it('silences only the operation an exception names', () => {
    const statements = distinct(30);
    expect(judge(report('request', 'GET /checkouts/remote', statements))).toEqual([]);
    expect(judge(report('live', 'live remote', statements))).toEqual([]);
    expect(judge(report('request', 'GET /checkouts/local', statements))).toHaveLength(1);
  });

  it('silences the statement that works the kept medians out, and no other status change', () => {
    const statements = distinct(30);
    expect(judge(report('status change', KEPT_MEDIANS_OPERATION, statements))).toEqual([]);
    expect(judge(report('status change', 'status change', statements))).toHaveLength(1);
  });
});

describe('QUERY_BUDGET_EXCEPTIONS', () => {
  it('holds only the two operations that follow a code host and the work of the kept medians, each with a reason', () => {
    expect(QUERY_BUDGET_EXCEPTIONS).toHaveLength(3);
    expect(QUERY_BUDGET_EXCEPTIONS.every((exception) => exception.reason.length > 0)).toBe(true);
  });
});
