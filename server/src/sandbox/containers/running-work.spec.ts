import { RunningWork } from './running-work';

describe('RunningWork', () => {
  it('counts each kind and sums the last samples', () => {
    const work = new RunningWork();
    work.start('a', 'agent');
    work.start('c1', 'check');
    work.start('c2', 'check');
    work.start('s', 'setup');
    work.sample('a', { cpuPercent: 10, rssBytes: 100 });
    work.sample('a', { cpuPercent: 40, rssBytes: 200 });
    work.sample('c1', { cpuPercent: 20, rssBytes: 50 });
    work.sample('s', { cpuPercent: 5, rssBytes: 5 });
    expect(work.load()).toEqual({ agents: 1, checks: 2, setups: 1, cpuPercent: 65, memoryBytes: 255 });
  });

  it('drops an ended container and ignores a sample for an unknown name', () => {
    const work = new RunningWork();
    work.start('a', 'agent');
    work.sample('a', { cpuPercent: 10, rssBytes: 100 });
    work.end('a');
    work.sample('a', { cpuPercent: 90, rssBytes: 900 });
    work.sample('other', { cpuPercent: 90, rssBytes: 900 });
    expect(work.load()).toEqual({ agents: 0, checks: 0, setups: 0, cpuPercent: 0, memoryBytes: 0 });
  });

  it('keeps the start and the need a container is linked to', () => {
    const work = new RunningWork();
    const need = { memoryBytes: 100, cpus: 1 };
    work.start('a', 'agent', { start: 'run/implement', need });
    work.start('c', 'check');
    work.sample('a', { cpuPercent: 10, rssBytes: 7 });
    expect(work.containers()).toEqual([
      { kind: 'agent', start: 'run/implement', need, cpuPercent: 10, rssBytes: 7 },
      { kind: 'check', cpuPercent: 0, rssBytes: 0 },
    ]);
  });

  it('leaves a service and the renderer out of the load that the stalled-server record reads', () => {
    const work = new RunningWork();
    work.start('a', 'agent');
    work.start('db', 'service', { start: 's' });
    work.start('renderer', 'renderer');
    work.sample('a', { cpuPercent: 10, rssBytes: 100 });
    work.sample('db', { cpuPercent: 30, rssBytes: 500 });
    work.sample('renderer', { cpuPercent: 20, rssBytes: 900 });
    expect(work.load()).toEqual({ agents: 1, checks: 0, setups: 0, cpuPercent: 10, memoryBytes: 100 });
    expect(work.containers()).toHaveLength(3);
  });

  it('tells a listener of each sample of a known container and of each end, until it unsubscribes', () => {
    const work = new RunningWork();
    const seen: string[] = [];
    const stop = work.onChange((event) => seen.push(event));
    work.start('a', 'agent');
    work.sample('a', { cpuPercent: 1, rssBytes: 1 });
    work.sample('other', { cpuPercent: 1, rssBytes: 1 });
    work.end('a');
    work.end('a');
    expect(seen).toEqual(['sample', 'end']);
    stop();
    work.start('b', 'agent');
    work.end('b');
    expect(seen).toEqual(['sample', 'end']);
  });
});
