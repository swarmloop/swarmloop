import {
  currentOperations,
  inOperation,
  note,
  noteChanged,
  onOperationEnd,
  recordStatement,
  type OperationReport,
} from './operation';

function statement(text: string, values: unknown[] = [], rows = 1) {
  return { text, values, rows };
}

/** Collects the reports of the operations that end while the test runs. */
function collectReports(): { reports: OperationReport[]; stop: () => void } {
  const reports: OperationReport[] = [];
  const stop = onOperationEnd((report) => reports.push(report));
  return { reports, stop };
}

describe('operation context', () => {
  let stop = () => undefined as void;
  let reports: OperationReport[] = [];

  beforeEach(() => {
    ({ reports, stop } = collectReports());
  });

  afterEach(() => {
    stop();
  });

  it('counts a statement of a nested operation to both operations', async () => {
    await inOperation({ kind: 'request', name: 'GET /outer' }, async () => {
      recordStatement(currentOperations(), statement('SELECT 1'));
      await inOperation({ kind: 'pass', name: 'inner' }, async () => {
        recordStatement(currentOperations(), statement('SELECT 2'));
      });
    });
    const inner = reports.find((report) => report.name === 'inner');
    const outer = reports.find((report) => report.name === 'GET /outer');
    expect(inner?.statements.map((one) => one.text)).toEqual(['SELECT 2']);
    expect(outer?.statements.map((one) => one.text)).toEqual(['SELECT 1', 'SELECT 2']);
  });

  it('keeps the operation in a timer started inside it: it counts while open and nothing once ended', async () => {
    let late = Promise.resolve(0);
    await inOperation({ kind: 'live', name: 'live timer' }, async () => {
      await new Promise<void>((resolve) =>
        setImmediate(() => {
          recordStatement(currentOperations(), statement('SELECT early'));
          resolve();
        }),
      );
      late = new Promise<number>((resolve) =>
        setImmediate(() => {
          recordStatement(currentOperations(), statement('SELECT late'));
          resolve(currentOperations().length);
        }),
      );
    });
    expect(await late).toBe(1);
    expect(reports[0].statements.map((one) => one.text)).toEqual(['SELECT early']);
  });

  it('records no statement after the operation ended', async () => {
    let capture = currentOperations();
    await inOperation({ kind: 'pass', name: 'ended' }, async () => {
      capture = currentOperations();
    });
    recordStatement(capture, statement('SELECT late'));
    expect(reports[0].statements).toEqual([]);
  });

  it('lists a changed, looked, reported or tuned id once in every open operation, and notes nothing outside one', async () => {
    noteChanged('outside');
    note('looked', 'outside');
    note('reported', 'outside');
    note('tuned', 'outside');
    await inOperation({ kind: 'pass', name: 'outer' }, async () => {
      noteChanged('run-a');
      await inOperation({ kind: 'status change', name: 'status change' }, async () => {
        noteChanged('run-b');
        noteChanged('run-b');
        note('looked', '1 web');
        note('looked', '1 web');
        note('reported', 'checks-report:web:runs:r5');
        note('reported', 'checks-report:web:runs:r5');
        note('tuned', 'tune-1');
        note('tuned', 'tune-1');
      });
    });
    const inner = reports.find((report) => report.name === 'status change');
    const outer = reports.find((report) => report.name === 'outer');
    expect(inner).toMatchObject({
      changed: ['run-b'],
      looked: ['1 web'],
      reported: ['checks-report:web:runs:r5'],
      tuned: ['tune-1'],
    });
    expect(outer).toMatchObject({
      changed: ['run-a', 'run-b'],
      looked: ['1 web'],
      reported: ['checks-report:web:runs:r5'],
      tuned: ['tune-1'],
    });
  });

  it('reports the name an operation was given later', async () => {
    await inOperation({ kind: 'request', name: 'GET /things/7' }, async (operation) => {
      operation.rename('GET /things/:id');
    });
    expect(reports[0]).toMatchObject({ kind: 'request', name: 'GET /things/:id' });
  });

  it('judges a statement of a nested status change apart in the outer report only', async () => {
    await inOperation({ kind: 'pass', name: 'outer' }, async () => {
      recordStatement(currentOperations(), statement('SELECT own'));
      await inOperation({ kind: 'status change', name: 'status change' }, async () => {
        recordStatement(currentOperations(), statement('UPDATE runs'));
      });
    });
    const apart = (name: string) =>
      reports.find((report) => report.name === name)?.statements.map((one) => [one.text, one.judgedApart]);
    expect(apart('outer')).toEqual([
      ['SELECT own', false],
      ['UPDATE runs', true],
    ]);
    expect(apart('status change')).toEqual([['UPDATE runs', false]]);
  });

  it('judges a statement of a nested planner turn apart in the outer report only', async () => {
    await inOperation({ kind: 'pass', name: 'backlog pass' }, async () => {
      recordStatement(currentOperations(), statement('SELECT own'));
      await inOperation({ kind: 'planner turn', name: 'planner turn' }, async () => {
        recordStatement(currentOperations(), statement('SELECT chat'));
      });
    });
    const apart = (name: string) =>
      reports.find((report) => report.name === name)?.statements.map((one) => [one.text, one.judgedApart]);
    expect(apart('backlog pass')).toEqual([
      ['SELECT own', false],
      ['SELECT chat', true],
    ]);
    expect(apart('planner turn')).toEqual([['SELECT chat', false]]);
  });

  it('gives equal values the same key and other values another, without holding them', async () => {
    await inOperation({ kind: 'pass', name: 'keys' }, async () => {
      const capture = currentOperations();
      recordStatement(capture, statement('SELECT $1', ['secret']));
      recordStatement(capture, statement('SELECT $1', ['secret']));
      recordStatement(capture, statement('SELECT $1', ['other']));
    });
    const [first, second, third] = reports[0].statements;
    expect(first.valuesKey).toBe(second.valuesKey);
    expect(first.valuesKey).not.toBe(third.valuesKey);
    expect(JSON.stringify(reports[0])).not.toContain('secret');
  });

  it('reports each end once to a listener, and not after the listener stopped', async () => {
    const own: string[] = [];
    const stopOwn = onOperationEnd((report) => own.push(report.name));
    await inOperation({ kind: 'pass', name: 'one' }, async () => undefined);
    stopOwn();
    await inOperation({ kind: 'pass', name: 'two' }, async () => undefined);
    expect(own).toEqual(['one']);
  });

  it('reports an operation whose function failed, and rethrows', async () => {
    await expect(
      inOperation({ kind: 'step', name: 'step plan' }, () => Promise.reject(new Error('failed'))),
    ).rejects.toThrow('failed');
    expect(reports.map((report) => report.name)).toEqual(['step plan']);
  });
});
