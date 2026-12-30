import { StepStopped } from '../agent/run/step-stopped';
import { haltSignal, runInHaltScope } from '../core/runtime/halt-scope';
import type { BacklogChange, LiveChange } from './change';
import { LiveHub } from './live.hub';

describe('LiveHub', () => {
  it('hands a change to its listeners outside the halt of the step that made it', async () => {
    const hub = new LiveHub();
    const signals: (AbortSignal | undefined)[] = [];
    const stop = hub.onChanged(() => signals.push(haltSignal()));
    const halt = new AbortController();
    halt.abort(new StepStopped());
    await runInHaltScope(halt.signal, async () => hub.changed({ kind: 'run', key: 'run-1', columns: ['state'] }));
    stop();
    expect(signals).toEqual([undefined]);
  });

  it('tells listeners when a run changes and when its log grows', () => {
    const hub = new LiveHub();
    const heard: LiveChange[] = [];
    const logs: string[] = [];
    const stopChanged = hub.onChanged((change) => heard.push(change));
    const stopLog = hub.onLog((entry) => logs.push('at' in entry ? entry.text : (entry.body ?? '')));

    hub.changed({ kind: 'run', key: 'run-1', columns: ['title'] });
    hub.log({ key: 'run-1', step: 'research', body: 'hello\n' });
    stopChanged();
    stopLog();
    hub.changed({ kind: 'run', key: 'run-2', columns: ['title'] });
    hub.log({ key: 'run-1', step: 'research', body: 'again\n' });

    expect(heard).toEqual([{ kind: 'run', key: 'run-1', columns: ['title'] }]);
    expect(logs).toEqual(['hello\n']);
  });

  it('tells listeners when a backlog conversation changes, until they stop', () => {
    const hub = new LiveHub();
    const seen: string[] = [];
    const stop = hub.onBacklog((entry) => seen.push(entry.backlog));

    hub.backlog({ backlog: 'alpha' });
    stop();
    hub.backlog({ backlog: 'beta' });

    expect(seen).toEqual(['alpha']);
  });

  it('tells listeners when a command of no run ended, until they stop', () => {
    const hub = new LiveHub();
    const seen: string[] = [];
    const stop = hub.onCommandEnded((entry) => seen.push(`${entry.actor}:${entry.view.commandId}:${entry.view.state}`));
    const view = { commandId: 'one', type: 'remote-refresh' as const, value: null, error: null };

    hub.commandEnded({ actor: 'ann', view: { ...view, state: 'succeeded' } });
    stop();
    hub.commandEnded({ actor: 'ann', view: { ...view, commandId: 'two', state: 'failed' } });

    expect(seen).toEqual(['ann:one:succeeded']);
  });

  it('sums parallel reviewer spend and drops a finished one', () => {
    const hub = new LiveHub();
    hub.log({
      key: 'run-1',
      step: 'code-review-quality',
      at: 0,
      text: 'q\n',
      usage: { tokensIn: 10, tokensOut: 1, usd: 2 },
    });
    hub.log({
      key: 'run-1',
      step: 'code-review-security',
      at: 0,
      text: 's\n',
      usage: { tokensIn: 4, tokensOut: 2, usd: 1 },
    });
    expect(hub.spendOf('run-1')).toEqual({ tokensIn: 14, tokensOut: 3, usd: 3 });
    hub.dropSpend('run-1', 'code-review-quality');
    expect(hub.spendOf('run-1')).toEqual({ tokensIn: 4, tokensOut: 2, usd: 1 });
  });

  it('keeps each step samples and notifies only when the session peak rises', () => {
    const hub = new LiveHub();
    const spent: string[] = [];
    hub.onSpend((key) => spent.push(key));
    hub.log({
      key: 'run-1',
      step: 'code-review-quality',
      at: 0,
      text: 'q\n',
      samples: [{ at: 't', cpu: 10, memory: 50, source: 'agent' }],
    });
    hub.log({
      key: 'run-1',
      step: 'code-review-security',
      at: 0,
      text: 's\n',
      samples: [{ at: 't', cpu: 40, memory: 5, source: 'agent' }],
    });
    expect(hub.peaksOf('run-1')).toEqual({ cpuPeak: 40, memPeak: 50 });
    expect(spent).toEqual(['run-1', 'run-1']);
    hub.log({
      key: 'run-1',
      step: 'code-review-security',
      at: 0,
      text: 's\n',
      samples: [{ at: 't', cpu: 1, memory: 1, source: 'agent' }],
    });
    expect(hub.peaksOf('run-1')).toEqual({ cpuPeak: 10, memPeak: 50 });
    expect(spent).toEqual(['run-1', 'run-1']);
    hub.dropSpend('run-1', 'code-review-quality');
    expect(hub.peaksOf('run-1')).toEqual({ cpuPeak: 10, memPeak: 50 });
    hub.clearSpend('run-1');
    expect(hub.peaksOf('run-1')).toEqual({ cpuPeak: 0, memPeak: 0 });
  });

  it('adds the samples of later parts, once each, and starts a command over at 0', () => {
    const hub = new LiveHub();
    const spent: string[] = [];
    hub.onSpend((key) => spent.push(key));
    const sample = (at: string, cpu: number, source = 'agent') => ({ at, cpu, memory: 1, source });
    hub.log({ key: 'run-1', step: 'implement', at: 0, text: 'a\n', samples: [sample('t1', 10)] });
    hub.log({ key: 'run-1', step: 'implement', at: 2, text: 'b\n', samples: [sample('t2', 30), sample('t1', 10)] });
    hub.log({ key: 'run-1', step: 'implement', at: 4, text: 'c\n', samples: [] });
    expect(hub.samplesOf('run-1', 'implement').map((item) => item.at)).toEqual(['t1', 't2']);
    expect(hub.peaksOf('run-1').cpuPeak).toBe(30);
    expect(spent).toEqual(['run-1', 'run-1']);
    hub.log({ key: 'run-1', step: 'checks', command: 0, at: 0, text: 'x\n', samples: [sample('t1', 5, '0')] });
    hub.log({ key: 'run-1', step: 'checks', command: 1, at: 0, text: 'y\n', samples: [sample('t1', 6, '1')] });
    hub.log({ key: 'run-1', step: 'checks', command: 0, at: 2, text: 'z\n', samples: [sample('t2', 7, '0')] });
    expect(hub.samplesOf('run-1', 'checks').map((item) => item.source + item.at)).toEqual(['0t1', '1t1', '0t2']);
    hub.log({ key: 'run-1', step: 'checks', command: 0, at: 0, text: '', samples: [] });
    expect(hub.samplesOf('run-1', 'checks').map((item) => item.source + item.at)).toEqual(['1t1']);
    hub.log({ key: 'run-1', step: 'checks', command: 1, body: 'waiting\n' });
    expect(hub.samplesOf('run-1', 'checks')).toHaveLength(1);
  });

  it('keeps the samples of a push with no text, so a page that joins mid-run gets the chart', () => {
    const hub = new LiveHub();
    const spent: string[] = [];
    hub.onSpend((key) => spent.push(key));
    const sample = (at: string, cpu: number) => ({ at, cpu, memory: 1, source: 'agent' });
    hub.log({
      key: 'run-1',
      step: 'implement',
      samples: [sample('t1', 10)],
      usage: { tokensIn: 1, tokensOut: 1, usd: 0 },
    });
    hub.log({ key: 'run-1', step: 'implement', samples: [sample('t2', 30), sample('t1', 10)] });
    hub.log({ key: 'run-1', step: 'implement', samples: [] });
    expect(hub.samplesOf('run-1', 'implement').map((item) => item.at)).toEqual(['t1', 't2']);
    expect(hub.peaksOf('run-1').cpuPeak).toBe(30);
    expect(spent).toContain('run-1');
  });

  it('starts the samples of a step over when an attempt begins, and keeps its check commands', () => {
    const hub = new LiveHub();
    const sample = (at: string, cpu: number) => ({ at, cpu, memory: 1, source: 'agent' });
    hub.log({ key: 'run-1', step: 'implement', samples: [sample('t1', 40)] });
    hub.log({ key: 'run-1', step: 'checks', command: 0, at: 0, text: 'x\n', samples: [sample('t1', 5)] });
    hub.log({ key: 'run-1', step: 'implement', restart: true });
    expect(hub.samplesOf('run-1', 'implement')).toEqual([]);
    hub.log({ key: 'run-1', step: 'implement', samples: [sample('t2', 10)] });
    expect(hub.samplesOf('run-1', 'implement').map((item) => item.at)).toEqual(['t2']);
    expect(hub.samplesOf('run-1', 'checks')).toHaveLength(1);
    expect(hub.peaksOf('run-1').cpuPeak).toBe(10);
  });

  it('passes an appended-events entry to its listeners until they unsubscribe', () => {
    const hub = new LiveHub();
    const seen: string[] = [];
    const stop = hub.onEvents((entry) => seen.push(`${entry.key}:${entry.events.length}`));
    hub.appended({ key: 'run-1', events: [] });
    stop();
    hub.appended({ key: 'run-2', events: [] });
    expect(seen).toEqual(['run-1:0']);
  });

  it('hands each kind of change to the listeners of changes, with what it says', () => {
    const hub = new LiveHub();
    const heard: LiveChange[] = [];
    hub.onChanged((change) => heard.push(change));
    const changes: LiveChange[] = [
      { kind: 'run', key: 'run-1', columns: ['state', 'stateReason'] },
      { kind: 'document', key: 'run-1', document: 'plan' },
      { kind: 'visit', key: 'run-1', step: 'implement' },
      { kind: 'loop', key: 'run-1' },
      { kind: 'review-round', key: 'run-1', step: 'code-review' },
      { kind: 'check', key: 'run-1', step: 'checks' },
      { kind: 'agent', key: 'run-1', step: 'implement' },
      { kind: 'removed', key: 'run-1' },
      { kind: 'label', key: 'run-1' },
    ];
    for (const change of changes) hub.changed(change);
    expect(heard).toEqual(changes);
  });

  it('tells listeners what a backlog transaction wrote, until they unsubscribe', () => {
    const hub = new LiveHub();
    const heard: BacklogChange[] = [];
    const stop = hub.onBacklogChanged((change) => heard.push(change));
    const change: BacklogChange = {
      backlog: 'main',
      own: false,
      mergeMode: false,
      tasks: ['first'],
      descriptions: [],
      removedTasks: [],
      milestones: [1],
      firstDecisionId: 1,
      endedDecisionIds: [],
      requirements: false,
      events: 2,
    };
    hub.backlogChanged(change);
    stop();
    hub.backlogChanged({ ...change, backlog: 'other' });
    expect(heard).toEqual([change]);
  });
});
