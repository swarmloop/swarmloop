import { currentOperations, onOperationEnd, recordStatement, type OperationReport } from './operation';
import { passRegister, type RegisteredPass } from './pass-register';
import { StepStopped } from '../../agent/run/step-stopped';
import { haltSignal, runInHaltScope } from './halt-scope';

describe('pass register', () => {
  const registered: RegisteredPass[] = [];
  let reports: OperationReport[];
  let stop: () => void;

  function register(...args: Parameters<typeof passRegister.register>): RegisteredPass {
    const one = passRegister.register(...args);
    registered.push(one);
    return one;
  }

  beforeEach(() => {
    reports = [];
    stop = onOperationEnd((report) => reports.push(report));
  });

  afterEach(() => {
    stop();
    for (const one of registered.splice(0)) one.forget();
  });

  it('runs a registered pass inside an operation of kind pass with its name', async () => {
    const pass = register({
      name: 'test pass',
      run: async () => {
        recordStatement(currentOperations(), { text: 'SELECT 1', values: [], rows: 1 });
      },
    });
    await pass.run();
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({ kind: 'pass', name: 'test pass' });
    expect(reports[0].statements.map((one) => one.text)).toEqual(['SELECT 1']);
  });

  it('runs a pass outside the halt of the step that started it', async () => {
    const seen: (AbortSignal | undefined)[] = [];
    const pass = register({
      name: 'halt probe pass',
      run: async () => {
        seen.push(haltSignal());
      },
    });
    const halt = new AbortController();
    halt.abort(new StepStopped());
    await runInHaltScope(halt.signal, () => pass.run());
    expect(seen).toEqual([undefined]);
  });

  it('keeps the operation open until the work the pass returned has ended', async () => {
    let finish: () => void = () => undefined;
    const pass = register({
      name: 'slow pass',
      run: () => new Promise<void>((resolve) => (finish = resolve)),
    });
    const running = pass.run();
    await Promise.resolve();
    expect(reports).toEqual([]);
    finish();
    await running;
    expect(reports.map((report) => report.name)).toEqual(['slow pass']);
  });

  it('runs a pass by its name inside its operation, and says so when no pass has the name', async () => {
    register({ name: 'named pass', run: async () => undefined });
    expect(await passRegister.run('named pass')).toBe(true);
    expect(reports.map((report) => [report.kind, report.name])).toEqual([['pass', 'named pass']]);
    expect(await passRegister.run('no such pass')).toBe(false);
    expect(reports).toHaveLength(1);
  });

  it('settles when the pass rejects', async () => {
    const pass = register({ name: 'failing pass', run: () => Promise.reject(new Error('down')) });
    await expect(pass.run()).resolves.toBeUndefined();
    expect(reports.map((report) => report.name)).toEqual(['failing pass']);
  });

  it('lists a name once after two registrations, and forgets only the registration it was asked to', () => {
    const first = register({ name: 'twice pass', run: async () => undefined });
    register({ name: 'twice pass', run: async () => undefined });
    expect(passRegister.names().filter((name) => name === 'twice pass')).toEqual(['twice pass']);
    first.forget();
    expect(passRegister.names()).toContain('twice pass');
    registered.forEach((one) => one.forget());
    expect(passRegister.names()).not.toContain('twice pass');
  });
});
