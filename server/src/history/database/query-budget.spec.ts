import type { OperationKind, OperationReport, StatementRecord } from '../../core/runtime/operation';
import { budgetOf, judge, QUERY_BUDGET_EXCEPTIONS } from './query-budget';

function sent(text: string, valuesKey = 'v', judgedApart = false): StatementRecord {
  return { text, valuesKey, rows: 1, judgedApart };
}

function distinct(count: number, text = 'SELECT 1'): StatementRecord[] {
  return Array.from({ length: count }, (_, index) => sent(`${text} /* ${index} */`));
}

function report(kind: OperationKind, name: string, statements: StatementRecord[], changed: string[] = []) {
  return { kind, name, statements, changed } satisfies OperationReport;
}

describe('budgetOf', () => {
  it('gives a GET request 8, and the run page and the Overview 15', () => {
    expect(budgetOf(report('request', 'GET /settings', []))).toBe(8);
    expect(budgetOf(report('request', 'GET /runs/:key', []))).toBe(15);
    expect(budgetOf(report('request', 'GET /overview', []))).toBe(15);
  });

  it('gives no number to a request that is not a GET', () => {
    expect(budgetOf(report('request', 'POST /runs', []))).toBeNull();
  });

  it('gives a live answer 8, and the step, runs and Overview answers 15', () => {
    expect(budgetOf(report('live', 'live brief', []))).toBe(8);
    for (const name of ['live step', 'live runs', 'live overview']) {
      expect(budgetOf(report('live', name, []))).toBe(15);
    }
  });

  it('gives a status change and a visit end 20, and a step 15', () => {
    expect(budgetOf(report('status change', 'status change', []))).toBe(20);
    expect(budgetOf(report('visit end', 'visit end', []))).toBe(20);
    expect(budgetOf(report('step', 'step plan', []))).toBe(15);
  });

  it('gives a pass 15 and 2 more for each run or repository it changed', () => {
    expect(budgetOf(report('pass', 'backlog pass', []))).toBe(15);
    expect(budgetOf(report('pass', 'backlog pass', [], ['a', 'b', 'c']))).toBe(21);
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
    expect(judge(report('pass', 'backlog pass', distinct(17)))).toHaveLength(1);
    expect(judge(report('pass', 'backlog pass', distinct(17), ['run-a']))).toEqual([]);
  });

  it('leaves out what a nested status change sent, which has its own budget', () => {
    const statements = [...distinct(15), ...distinct(10).map((one) => ({ ...one, judgedApart: true }))];
    expect(judge(report('pass', 'backlog pass', statements))).toEqual([]);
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
});

describe('QUERY_BUDGET_EXCEPTIONS', () => {
  it('holds only the two operations that follow a code host, each with a reason', () => {
    expect(QUERY_BUDGET_EXCEPTIONS).toHaveLength(2);
    expect(QUERY_BUDGET_EXCEPTIONS.every((exception) => exception.reason.length > 0)).toBe(true);
  });
});
