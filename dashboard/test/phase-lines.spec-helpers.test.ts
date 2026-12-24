import { describe, expect, it } from 'vitest';
import { phaseLine, workerLine, type WorkerReady } from './phase-lines.spec-helpers';

describe('workerLine', () => {
  const ready = (phases: Partial<WorkerReady>): WorkerReady => ({
    contextMs: 12.4,
    windowMs: 800.6,
    loadMs: 2400.2,
    ...phases,
  });
  const start = { processToAttachMs: 9100.4, setupToAttachMs: 3200.2, wholeMs: 4300.6 };

  it('prints each phase of the start in milliseconds', () => {
    expect(workerLine(552.2, ready({ firstAnswerMs: 1954.4, firstApiAnswerMs: 200 }), start)).toBe(
      "worker ready: attach through the CDP door and relay 552 ms, context 12 ms, page in its own window 801 ms, app's first answer 1954 ms, first API answer 200 ms, worker process start to attach 9100 ms, app load up to its first API answer 2400 ms, test setup loaded to attach 3200 ms, whole start 4301 ms",
    );
  });

  it('says not seen for a phase that was not seen', () => {
    expect(workerLine(1, ready({}), start)).toContain("app's first answer not seen, first API answer not seen");
  });

  it('opens a stalled start with its stage and limit, and says not seen for what it did not reach', () => {
    const line = workerLine(
      undefined,
      { stalled: { stage: 'window close', limitMs: 27999.6 }, contextMs: 12.4 },
      start,
    );
    expect(line).toBe(
      "worker start stalled: window close did not finish within 28000 ms; attach through the CDP door and relay not seen, context 12 ms, page in its own window not seen, app's first answer not seen, first API answer not seen, worker process start to attach 9100 ms, app load up to its first API answer not seen, test setup loaded to attach 3200 ms, whole start 4301 ms",
    );
  });
});

describe('phaseLine', () => {
  it('prints the phases of a test after its existing fields', () => {
    const line = phaseLine('shows tasks', {
      windowMs: 3600.4,
      firstAnswerMs: 1300,
      firstApiAnswerMs: 400,
      contextMs: 50.2,
      sincePreviousStepMs: 120.7,
      stepsMs: 2500.2,
      teardownMs: 45.5,
    });
    expect(line).toBe(
      "phases of shows tasks: page in its own window 3600 ms, app's first answer 1300 ms, first API answer 400 ms, context 50 ms, runner's work since the worker's previous step 121 ms, test steps 2500 ms, page teardown 46 ms",
    );
  });

  it('says not seen for a phase of a test that was not seen', () => {
    expect(phaseLine('shows tasks', {})).toBe(
      "phases of shows tasks: page in its own window not seen, app's first answer not seen, first API answer not seen, context not seen, runner's work since the worker's previous step not seen, test steps not seen, page teardown not seen",
    );
  });

  it("prints the navigation's request, response and failure after the existing fields", () => {
    const line = phaseLine('shows tasks', {
      teardownMs: 45.5,
      navigation: { requestMs: 12.4, responseMs: 340.6, status: 200 },
    });
    expect(line).toMatch(
      / page teardown 46 ms, navigation's request 12 ms, navigation's response 200 at 341 ms, navigation's failure none$/,
    );
    expect(phaseLine('shows tasks', { navigation: { requestMs: 1, failure: 'net::ERR_ABORTED' } })).toMatch(
      /navigation's failure net::ERR_ABORTED$/,
    );
  });

  it("says not seen for a navigation's response that was not seen", () => {
    expect(phaseLine('shows tasks', { navigation: { requestMs: 5 } })).toMatch(
      /navigation's request 5 ms, navigation's response not seen, navigation's failure none$/,
    );
  });
});

describe('phaseLine with the connection watched', () => {
  it("prints the navigate command's fields after the navigation's fields", () => {
    const line = phaseLine('shows tasks', {
      teardownMs: 45.5,
      navigation: { requestMs: 12.4, responseMs: 340.6, status: 200 },
      browserNavigation: { sentMs: 3.2, answeredMs: 5.4, requestMs: 11.6 },
    });
    expect(line).toMatch(
      /navigation's failure none, the page's navigate command sent 3 ms, answered 5 ms, the browser's navigation request 12 ms$/,
    );
  });

  it('says not seen for a command, an answer or a request that was not seen', () => {
    expect(phaseLine('shows tasks', { browserNavigation: {} })).toMatch(
      /page teardown not seen, the page's navigate command sent not seen, answered not seen, the browser's navigation request not seen$/,
    );
    expect(phaseLine('shows tasks', { browserNavigation: { sentMs: 7 } })).toMatch(
      /navigate command sent 7 ms, answered not seen, the browser's navigation request not seen$/,
    );
  });

  it('is the line it was before when the connection was not watched', () => {
    expect(phaseLine('shows tasks', { teardownMs: 45.5 })).not.toContain('navigate command');
  });
});

describe('phaseLine with the page opened at a size', () => {
  it('prints the sizing before the navigation after the existing fields', () => {
    const line = phaseLine('shows tasks', {
      navigation: { requestMs: 12.4, responseMs: 340.6, status: 200 },
      browserNavigation: { sentMs: 3.2, answeredMs: 5.4, requestMs: 11.6 },
      sizingBeforeNavigation: { ms: 27577.3, finished: true },
    });
    expect(line).toMatch(/the browser's navigation request 12 ms, sizing before the navigation 27577 ms$/);
  });

  it('says the sizing was not finished when the test ended during it', () => {
    const line = phaseLine('shows tasks', { sizingBeforeNavigation: { ms: 27577.3, finished: false } });
    expect(line).toMatch(/sizing before the navigation 27577 ms \(not finished\)$/);
  });

  it('prints the sizing after the navigation after the sizing before it', () => {
    const line = phaseLine('shows tasks', {
      sizingBeforeNavigation: { ms: 12.4, finished: true },
      sizingAfterNavigation: { ms: 340.6, finished: true, stage: "waiting for the page's report of its size" },
    });
    expect(line).toMatch(/sizing before the navigation 12 ms, sizing after the navigation 341 ms$/);
  });

  it('says in which stage the sizing after the navigation stood when the test ended during it', () => {
    expect(
      phaseLine('shows tasks', { sizingAfterNavigation: { ms: 27577.3, finished: false, stage: 'sending the size' } }),
    ).toMatch(/sizing after the navigation 27577 ms \(not finished, sending the size\)$/);
    expect(
      phaseLine('shows tasks', {
        sizingAfterNavigation: { ms: 5, finished: false, stage: "waiting for the page's report of its size" },
      }),
    ).toMatch(/\(not finished, waiting for the page's report of its size\)$/);
  });

  it('is the line it was before when neither the sizing after the navigation nor an unanswered command is set', () => {
    const line = phaseLine('shows tasks', { sizingBeforeNavigation: { ms: 12.4, finished: true } });
    expect(line).not.toContain('sizing after the navigation');
    expect(line).not.toContain('unanswered command');
  });
});

describe('phaseLine with the page unanswered commands watched', () => {
  it("names the method and the time of the page's oldest unanswered command, last", () => {
    const line = phaseLine('shows tasks', {
      sizingAfterNavigation: { ms: 5, finished: false, stage: 'sending the size' },
      unansweredCommand: { method: 'Emulation.setDeviceMetricsOverride', sentMs: 27500.4 },
    });
    expect(line).toMatch(
      /\(not finished, sending the size\), the page's oldest unanswered command Emulation\.setDeviceMetricsOverride sent 27500 ms$/,
    );
  });

  it('says none when the browser answered every command of the page', () => {
    expect(phaseLine('shows tasks', { unansweredCommand: null })).toMatch(
      /page teardown not seen, the page's oldest unanswered command none$/,
    );
  });
});
