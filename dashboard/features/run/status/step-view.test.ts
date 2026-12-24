import assert from 'node:assert/strict';
import { describe, it } from 'vitest';
import {
  decisionLine,
  reportAgrees,
  shownStatus,
  stepText,
  tokenUsage,
  usage,
  visitChecks,
  windowLabel,
  withLog,
  withPush,
  withSamples,
} from './step-view.ts';
import type { StepView } from '@contract/api';
import { reviewLog } from '../../../test/fixtures/review-log.ts';

const doneLog = `${reviewLog('ok')}\n`;
const waitingLog = `${reviewLog('return')}\n`;
const failedLog = '{"type":"result"}\n';

function visit(partial: Partial<StepView['visits'][number]> = {}): StepView['visits'][number] {
  return {
    id: 1,
    key: 'visit-1',
    attempt: 1,
    status: 'running',
    model: null,
    mode: null,
    durationMs: 5,
    tokensIn: 0,
    tokensOut: 0,
    usd: 0,
    cpuAvg: 0,
    cpuPeak: 0,
    memAvg: 0,
    memPeak: 0,
    killReason: null,
    decision: null,
    attemptId: null,
    logBytes: 0,
    documents: [],
    logMessages: [],
    exchanges: [],
    samples: [],
    ...partial,
  };
}

function assertNow(iso: string, before: number, after: number): void {
  const time = Date.parse(iso);
  assert.equal(Number.isNaN(time), false);
  assert.equal(time >= before && time <= after, true);
}

const recorded = { descriptor: { name: 'implement', kind: 'agent' as const }, eventsCursor: 0, filesRemoved: false };

describe('decisionLine', () => {
  it('keeps the last decision line', () => {
    assert.equal(decisionLine('a\n decision: ok \nnope\ndecision: return'), 'decision: return');
    assert.equal(decisionLine('decision:ok'), 'decision:ok');
    assert.equal(decisionLine('none'), null);
  });
});

describe('reportAgrees', () => {
  it('accepts a missing decision and rejects a mismatch', () => {
    assert.equal(reportAgrees(undefined, 'decision: ok'), false);
    assert.equal(reportAgrees('', 'decision: ok'), false);
    assert.equal(reportAgrees('hello', null), true);
    assert.equal(reportAgrees('hello', 'decision: ok'), true);
    assert.equal(reportAgrees('decision: ok', null), true);
    assert.equal(reportAgrees('decision: ok', 'decision: ok'), true);
    assert.equal(reportAgrees('decision: ok', 'decision: return'), false);
  });
});

describe('shownStatus', () => {
  it('maps review decisions and folds a waiting step that is not the live wait', () => {
    assert.equal(shownStatus('running', true, 'failed', 'code-review', 'decision: ok'), 'running');
    assert.equal(shownStatus('idle', true, 'failed', 'code-review', 'decision: ok'), 'done');
    assert.equal(shownStatus('idle', true, 'failed', 'code-review', 'decision: return'), 'returned');
    assert.equal(shownStatus('idle', true, undefined, 'code-review', null), 'idle');
    assert.equal(shownStatus('waiting', true, 'failed', 'code-review-quality', 'decision: ok'), 'done');
    assert.equal(shownStatus('waiting', true, undefined, 'code-review-quality', null), 'waiting');
    assert.equal(shownStatus('failed', false, 'running', 'code-review-quality', null), 'failed');
    assert.equal(shownStatus('waiting', true, 'waiting', 'implement', null), 'waiting');
    assert.equal(shownStatus('waiting', false, 'waiting', 'implement', null), 'done');
    assert.equal(shownStatus('waiting', true, 'failed', 'implement', null), 'done');
    assert.equal(shownStatus('blocked', true, 'blocked', 'implement', null), 'blocked');
  });

  it('shows a loop visit that sent work back as returned, never done', () => {
    assert.equal(shownStatus('waiting', true, undefined, 'checks', null), 'returned');
    assert.equal(shownStatus('waiting', false, 'running', 'checks', null), 'returned');
    assert.equal(shownStatus('waiting', false, 'waiting', 'pipeline', null), 'returned');
    assert.equal(shownStatus('waiting', true, 'waiting', 'pipeline', null), 'waiting');
    assert.equal(shownStatus('failed', true, 'failed', 'checks', null), 'failed');
  });

  it('shows a visit a server restart cut as interrupted, and another failed visit as failed', () => {
    assert.equal(shownStatus('failed', true, 'waiting', 'checks', null, 'process died'), 'interrupted');
    assert.equal(shownStatus('failed', true, 'failed', 'checks', null, null), 'failed');
    assert.equal(shownStatus('failed', true, 'failed', 'checks', null, 'time limit'), 'failed');
  });
});

describe('visitChecks', () => {
  it('reads angle documents and skips the report, residual, and log', () => {
    assert.deepEqual(visitChecks(undefined), []);
    assert.deepEqual(
      visitChecks(
        visit({
          documents: [
            { kind: 'review_quality', body: 'note\ndecision: ok\n', attempt: 1, createdAt: 't' },
            { kind: 'review_report', body: 'decision: return', attempt: 1, createdAt: 't' },
            { kind: 'review_residual', body: 'left', attempt: 1, createdAt: 't' },
            { kind: 'log', body: 'log', attempt: 1, createdAt: 't' },
            { kind: 'review_security', body: 'plain', attempt: 1, createdAt: 't' },
          ],
        }),
      ),
      [
        { name: 'quality', decision: 'decision: ok', body: 'note\ndecision: ok\n' },
        { name: 'security', decision: null, body: 'plain' },
      ],
    );
  });
});

describe('stepText', () => {
  const logs = [
    { type: 'text', text: 'L1', code: null },
    { type: 'text', text: 'L2', code: null },
  ];
  const stored = visit({
    decision: 'decision: return',
    logMessages: logs,
    documents: [
      { kind: 'log', attempt: 1, body: 'L1\nL2', createdAt: 't' },
      { kind: 'review_report', attempt: 1, body: 'report\ndecision: ok', createdAt: 't' },
      { kind: 'plan', attempt: 1, body: 'plan', createdAt: 't' },
      { kind: 'note', attempt: 1, body: '', createdAt: 't' },
    ],
  });

  it("gives the visit's log messages and prefers a selected check, then an agreeing report, then angle notes, then other documents", () => {
    assert.deepEqual(stepText('implement', undefined, undefined, []), { logs: [], document: '' });
    assert.deepEqual(stepText('code-review', stored, { body: 'picked' }, [{ body: 'angle' }]), {
      logs: [],
      document: 'picked',
    });
    assert.deepEqual(stepText('code-review', stored, undefined, []), { logs, document: '' });
    assert.deepEqual(stepText('code-review', { ...stored, decision: 'decision: ok' }, undefined, [{ body: 'angle' }]), {
      logs,
      document: 'report\ndecision: ok',
    });
    assert.deepEqual(
      stepText('implement', visit({ documents: [] }), undefined, [{ body: 'one' }, { body: '' }, { body: 'two' }]),
      {
        logs: [],
        document: 'one\n\ntwo',
      },
    );
    assert.deepEqual(stepText('implement', stored, undefined, []), { logs, document: '' });
  });
});

describe('stepText report', () => {
  const old = visit({
    decision: 'decision: ok',
    documents: [{ kind: 'review_report', attempt: 1, body: 'stored report\ndecision: ok', createdAt: 't' }],
  });

  it('shows the live report of the latest visit, and the stored document for an older visit or an old run', () => {
    assert.equal(stepText('code-review', old, undefined, [], '## live report').document, '## live report');
    assert.equal(stepText('code-review', old, undefined, [], undefined).document, 'stored report\ndecision: ok');
    assert.equal(stepText('implement', old, undefined, [], '## live report').document, '');
  });

  it('lets a picked check win over the live report', () => {
    assert.equal(stepText('code-review', old, { body: 'picked' }, [], '## live report').document, 'picked');
  });
});

describe('tokenUsage', () => {
  it('gives nothing when the server reports no usage', () => {
    assert.deepEqual(tokenUsage(), {});
  });

  it('gives the counts and money the server reports', () => {
    assert.deepEqual(tokenUsage({ tokensIn: 7, tokensOut: 9, usd: 1.25 }), { tokensIn: 7, tokensOut: 9, usd: 1.25 });
    assert.deepEqual(tokenUsage({ tokensIn: 0, tokensOut: 0, usd: 1 }), { tokensIn: 0, tokensOut: 0, usd: 1 });
  });
});

describe('usage', () => {
  it('averages samples and rounds memory', () => {
    assert.deepEqual(usage([]), { cpuAvg: 0, cpuPeak: 0, memAvg: 0, memPeak: 0 });
    assert.deepEqual(
      usage([
        { cpu: 1, memory: 10 },
        { cpu: 2, memory: 11 },
      ]),
      { cpuAvg: 1.5, cpuPeak: 2, memAvg: 11, memPeak: 11 },
    );
  });
});

describe('withLog', () => {
  it('returns the same view when there is no visit or a finished chip already has samples', () => {
    const empty = { step: 'implement', checks: [], ...recorded, visits: [] };
    assert.equal(withLog(empty, 'body', []), empty);
    const sampled = {
      step: 'code-review-quality',
      checks: [],
      ...recorded,
      visits: [visit({ status: 'done', samples: [{ at: 't', cpu: 1, memory: 2, source: 'agent' }] })],
    };
    assert.equal(withLog(sampled, doneLog, [{ at: 'n', cpu: 9, memory: 9, source: 'agent' }]), sampled);
    const quiet = {
      step: 'code-review-quality',
      checks: [],
      ...recorded,
      visits: [visit({ status: 'done', samples: [] })],
    };
    assert.equal(withLog(quiet, doneLog, []), quiet);
  });

  it('stores samples on a finished chip that had none', () => {
    const current = visit({ status: 'failed', samples: [], tokensIn: 5 });
    const samples = [{ at: 't', cpu: 4, memory: 50, source: 'agent' }];
    const next = withLog({ step: 'code-review-quality', checks: [], ...recorded, visits: [current] }, doneLog, samples);
    assert.equal(next.visits[0]?.status, 'failed');
    assert.equal(next.visits[0]?.tokensIn, 5);
    assert.deepEqual(next.visits[0]?.samples, samples);
    assert.equal(next.visits[0]?.cpuAvg, 4);
    assert.equal(next.visits[0]?.cpuPeak, 4);
    assert.equal(next.visits[0]?.memAvg, 50);
    assert.equal(next.visits[0]?.memPeak, 50);
  });

  it('adds no visit when a finished visit is still receiving a log', () => {
    const current = visit({
      status: 'done',
      attempt: 4,
      documents: [{ kind: 'log', attempt: 4, body: 'old', createdAt: 't' }],
    });
    const view = { step: 'implement', checks: [], ...recorded, visits: [current] };

    const next = withLog(view, 'still going', [{ at: 't', cpu: 2, memory: 10, source: 'agent' }]);

    assert.equal(next.visits.length, 1);
    assert.equal(next.visits[0]?.status, 'done');
    assert.deepEqual(next.visits[0]?.documents, current.documents);
  });

  /** A reviewer's log ends in the stream shape of its runtime; the status is what the server sent for the stored visit. */
  const SHAPES = [
    [
      'Claude Code',
      'claude-opus-5-5',
      '{"type":"result","subtype":"success","result":"decision: return"}\nprocess exited 0',
    ],
    ['Codex', 'gpt-5.5-codex', '{"type":"turn.completed","usage":{"input_tokens":1}}\nprocess exited 0'],
    ['Cursor', 'composer-2', '{"type":"result","subtype":"error","result":"failed"}\nprocess killed: timeout'],
  ] as const;

  it.each(SHAPES.flatMap((shape) => ['done', 'returned', 'failed'].map((status) => [...shape, status] as const)))(
    'leaves the status of a %s reviewer (%s) as the server sent it: %j then %s',
    (_runtime, model, log, status) => {
      const view = (own: string) => ({
        step: 'code-review-code',
        checks: [],
        ...recorded,
        visits: [visit({ status: own, model, decision: status === 'failed' ? null : `decision: ${status}` })],
      });
      assert.equal(withLog(view(status), log, []).visits[0]?.status, status);
      assert.equal(withLog(view('running'), log, []).visits[0]?.status, 'running');
    },
  );

  it('keeps one visit when the status of the running visit changes', () => {
    const view = { step: 'implement', checks: [], ...recorded, visits: [visit({ status: 'running', attempt: 2 })] };
    const finished = withLog(view, doneLog, []);

    assert.equal(finished.visits.length, 1);
    assert.equal(finished.visits[0]?.status, 'running');
    assert.equal(withLog(finished, 'late output', []).visits.length, 1);
  });

  it('replaces a running log, adds one when missing, and applies a live decision', () => {
    const logged = visit({
      status: 'running',
      tokensIn: 1,
      documents: [{ kind: 'log', attempt: 1, body: 'old', createdAt: '2020-01-01T00:00:00.000Z' }],
    });
    const replaced = withLog({ step: 'implement', checks: [], ...recorded, visits: [logged] }, 'new', []);
    assert.equal(replaced.visits[0]?.documents[0]?.body, 'new');
    assert.deepEqual(replaced.visits[0]?.logMessages, [{ type: 'note', text: 'new', code: null }]);
    assert.equal(replaced.visits[0]?.documents[0]?.createdAt, '2020-01-01T00:00:00.000Z');
    assert.equal(replaced.visits[0]?.status, 'running');
    assert.equal(replaced.visits[0]?.tokensIn, 1);

    const noted = visit({
      status: 'running',
      attempt: 2,
      documents: [{ kind: 'note', attempt: 2, body: 'n', createdAt: '2020-01-01T00:00:00.000Z' }],
    });
    const before = Date.now();
    const added = withLog({ step: 'implement', checks: [], ...recorded, visits: [noted] }, 'live', []);
    const after = Date.now();
    assert.equal(added.visits[0]?.documents[0]?.body, 'n');
    assert.equal(added.visits[0]?.documents[1]?.kind, 'log');
    assert.equal(added.visits[0]?.documents[1]?.attempt, 2);
    assert.equal(added.visits[0]?.documents[1]?.body, 'live');
    assertNow(added.visits[0]?.documents[1]?.createdAt ?? '', before, after);

    const passed = withLog(
      {
        step: 'code-review',
        checks: [],
        ...recorded,
        visits: [visit({ status: 'running', decision: 'decision: ok' })],
      },
      waitingLog,
      [],
    );
    assert.equal(passed.visits[0]?.status, 'running');
    const failed = withLog(
      { step: 'code-review', checks: [], ...recorded, visits: [visit({ status: 'running' })] },
      failedLog,
      [],
    );
    assert.equal(failed.visits[0]?.status, 'running');
    const counted = withLog(
      { step: 'implement', checks: [], ...recorded, visits: [visit({ status: 'running' })] },
      'plain',
      [],
      {
        tokensIn: 8,
        tokensOut: 1,
        usd: 0.4,
      },
    );
    assert.equal(counted.visits[0]?.tokensIn, 8);
    assert.equal(counted.visits[0]?.tokensOut, 1);
    assert.equal(counted.visits[0]?.usd, 0.4);
  });
});

describe('the visits of a step', () => {
  const stored = (count: number) =>
    Array.from({ length: count }, (_, index) =>
      visit({ id: index + 1, key: `visit-${index + 1}`, attempt: index + 1, status: 'done' }),
    );
  const live = (attempt: number) => visit({ id: -1, key: `live-implement-${attempt}`, attempt, status: 'running' });
  const view = (visits: StepView['visits']): StepView => ({ step: 'implement', checks: [], ...recorded, visits });

  it('keeps the visits the server listed when a live log arrives', () => {
    const first = view([...stored(13), live(14)]);

    const logged = withLog(first, 'more output', []);
    assert.equal(logged.visits.length, 14);
    assert.equal(logged.visits.at(-1)?.documents[0]?.body, 'more output');

    const refetched = view([...stored(14), live(15)]);
    const again = withLog(refetched, 'more output', []);
    assert.equal(again.visits.length, 15);
    assert.equal(again.visits.at(-1)?.key, 'live-implement-15');
  });

  it('opens no visit once the last one finished: only the server opens a visit', () => {
    const closed = view(stored(13));

    assert.equal(withLog(closed, 'live', []).visits.length, 13);
  });
});

void describe('windowLabel', () => {
  void it('says a relaunched step that has run before will run again, and one that has not is not started', () => {
    const done = visit({ status: 'done' });
    assert.equal(windowLabel(false, 'again', done, true, 'waiting', 'commit'), 'Will run again');
    assert.equal(windowLabel(false, 'idle', done, true, 'waiting', 'commit'), 'Not started');
    assert.equal(windowLabel(false, 'done', done, true, 'waiting', 'commit'), 'done');
  });
});

describe('withSamples and withLog samples', () => {
  const sample = (at: string, source = 'agent', cpu = 1) => ({ at, cpu, memory: 10, source });
  const base = (samples: StepView['visits'][number]['samples']): StepView => ({
    step: 'implement',
    checks: [],
    ...recorded,
    visits: [visit({ status: 'running', samples })],
  });

  it('merges new samples with those the step view read, one per time and source', () => {
    const next = withSamples(base([sample('t1'), sample('t2')]), [sample('t2'), sample('t3')]);
    assert.deepEqual(
      next.visits[0]?.samples.map((item) => item.at),
      ['t1', 't2', 't3'],
    );
    assert.equal(next.visits[0]?.cpuPeak, 1);
  });

  it('merges the samples a log brings with the stored ones of a running visit', () => {
    const next = withLog(base([sample('t1')]), 'body', [sample('t2', 'agent', 9)]);
    assert.deepEqual(
      next.visits[0]?.samples.map((item) => item.at),
      ['t1', 't2'],
    );
    assert.equal(next.visits[0]?.cpuPeak, 9);
  });

  it('takes the usage an agent attempt pushed, and keeps the visit tokens while it has used none', () => {
    const running = base([sample('t1')]);
    const pushed = withSamples(running, [], { tokensIn: 30, tokensOut: 4, usd: 0.5 });
    assert.deepEqual([pushed.visits[0]?.tokensIn, pushed.visits[0]?.tokensOut, pushed.visits[0]?.usd], [30, 4, 0.5]);
    const idle = withSamples(pushed, [], { tokensIn: 0, tokensOut: 0, usd: 0 });
    assert.equal(idle.visits[0]?.tokensIn, 30);
  });

  it('leaves a finished visit as it is when a push arrives late', () => {
    const done: StepView = { ...base([]), visits: [visit({ status: 'done' })] };
    assert.equal(withSamples(done, [sample('t9')], { tokensIn: 1, tokensOut: 1, usd: 1 }), done);
  });

  it('takes a wait note off a running visit when the agent pushes, and leaves a finished visit alone', () => {
    const note = { kind: 'log', attempt: 1, body: 'waiting for a place', createdAt: 't' };
    const running: StepView = { ...base([]), visits: [visit({ status: 'running', documents: [note] })] };
    assert.deepEqual(withPush(running, [sample('t1')]).visits[0]?.documents, []);
    const shown = visit({
      status: 'running',
      documents: [note],
      logMessages: [{ type: 'note', text: 'waiting for a place', code: null }],
    });
    assert.deepEqual(withPush({ ...base([]), visits: [shown] }, [sample('t1')]).visits[0]?.logMessages, []);
    const done: StepView = { ...base([]), visits: [visit({ status: 'done', documents: [note] })] };
    assert.equal(withPush(done, [sample('t1')]), done);
  });
});
