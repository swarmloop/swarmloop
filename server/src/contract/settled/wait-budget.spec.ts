import { startBudget } from './wait-budget';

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
