import { answerWithin, READ_FLOOR_MS, readWithin, startBudget, TEST_DEADLINE_MARGIN_MS } from './wait-budget';

describe('startBudget', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('counts down from its limit and stops at 0', () => {
    const budget = startBudget(15_000);
    expect(budget.limitMs).toBe(15_000);
    expect(budget.leftMs()).toBe(15_000);
    jest.advanceTimersByTime(10_000);
    expect(budget.leftMs()).toBe(5_000);
    jest.advanceTimersByTime(20_000);
    expect(budget.leftMs()).toBe(0);
  });

  it('counts from the moment it started', () => {
    jest.advanceTimersByTime(7_000);
    const budget = startBudget(15_000);
    jest.advanceTimersByTime(1_000);
    expect(budget.leftMs()).toBe(14_000);
  });
});

describe('startBudget under a test deadline', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('ends two budgets of one test a margin before its deadline, the second cut to what is left', () => {
    const endsAt = performance.now() + 30_000;
    const first = startBudget(15_000, { endsAt });
    expect(first.limitMs).toBe(15_000);
    jest.advanceTimersByTime(14_000);
    const second = startBudget(15_000, { endsAt });
    expect(second.limitMs).toBe(30_000 - TEST_DEADLINE_MARGIN_MS - 14_000);
    jest.advanceTimersByTime(20_000);
    expect(second.leftMs()).toBe(0);
    expect(performance.now()).toBeGreaterThan(endsAt - TEST_DEADLINE_MARGIN_MS);
  });

  it('gives a budget of 0 when the deadline is too near', () => {
    expect(startBudget(15_000, { endsAt: performance.now() + 1_000 }).limitMs).toBe(0);
  });

  it('keeps its whole limit with no deadline, or one that is far', () => {
    expect(startBudget(15_000).limitMs).toBe(15_000);
    expect(startBudget(15_000, { endsAt: Infinity }).limitMs).toBe(15_000);
    expect(startBudget(15_000, { endsAt: performance.now() + 60_000 }).limitMs).toBe(15_000);
  });
});

describe('readWithin', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('gives the value of a read that answers, and leaves no timer behind', async () => {
    expect(await readWithin(startBudget(15_000), () => Promise.resolve('faces'))).toEqual({
      answered: true,
      value: 'faces',
    });
    expect(jest.getTimerCount()).toBe(0);
  });

  it('gives up on a read that never answers at what the budget leaves, and leaves no timer behind', async () => {
    const budget = startBudget(15_000);
    jest.advanceTimersByTime(10_000);
    const started = performance.now();
    const read = readWithin(budget, () => new Promise<string>(() => undefined));
    await jest.advanceTimersByTimeAsync(5_000);
    expect(await read).toEqual({ answered: false, waitedMs: 5_000 });
    expect(performance.now() - started).toBe(5_000);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('gives a spent budget the floor to answer', async () => {
    const budget = startBudget(1_000);
    jest.advanceTimersByTime(2_000);
    const read = readWithin(budget, () => new Promise<string>(() => undefined));
    await jest.advanceTimersByTimeAsync(READ_FLOOR_MS);
    expect(await read).toEqual({ answered: false, waitedMs: READ_FLOOR_MS });
  });
});

describe('answerWithin with no limit', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('waits for a read as long as it takes, with no timer started', async () => {
    let answer!: (value: string) => void;
    const read = answerWithin(() => new Promise<string>((resolve) => (answer = resolve)), Infinity);
    expect(jest.getTimerCount()).toBe(0);
    await jest.advanceTimersByTimeAsync(10 * 60_000);
    answer('late');
    expect(await read).toEqual({ answered: true, value: 'late' });
  });
});
