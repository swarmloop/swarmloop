import { LiveHub } from './live.hub';

describe('LiveHub', () => {
  it('tells listeners when a run changes and when its log grows', () => {
    const hub = new LiveHub();
    const keys: string[] = [];
    const logs: string[] = [];
    const stopChanged = hub.onChanged((key) => keys.push(key));
    const stopLog = hub.onLog((entry) => logs.push('body' in entry ? entry.body : entry.text));

    hub.changed('run-1');
    hub.log({ key: 'run-1', step: 'research', body: 'hello\n' });
    stopChanged();
    stopLog();
    hub.changed('run-2');
    hub.log({ key: 'run-1', step: 'research', body: 'again\n' });

    expect(keys).toEqual(['run-1']);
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
    const stop = hub.onCommandEnded((entry) => seen.push(`${entry.commandId}:${entry.state}`));

    hub.commandEnded({ commandId: 'one', state: 'succeeded' });
    stop();
    hub.commandEnded({ commandId: 'two', state: 'failed' });

    expect(seen).toEqual(['one:succeeded']);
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

  it('passes an appended-events entry to its listeners until they unsubscribe', () => {
    const hub = new LiveHub();
    const seen: number[] = [];
    const stop = hub.onEvents((entry) => seen.push(entry.seq));
    hub.appended({ key: 'run-1', step: 'implement', seq: 4 });
    stop();
    hub.appended({ key: 'run-1', step: 'implement', seq: 5 });
    expect(seen).toEqual([4]);
  });

  it("tells listeners when a person's backlog write is done, until they unsubscribe", () => {
    const hub = new LiveHub();
    let heard = 0;
    const stop = hub.onBacklogWritten(() => (heard += 1));
    hub.backlogWritten();
    stop();
    hub.backlogWritten();
    expect(heard).toBe(1);
  });
});
