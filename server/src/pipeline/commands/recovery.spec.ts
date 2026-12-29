import { RunStop } from '../../agent/run/stop';
import { CommandRecovery } from './recovery';

describe('CommandRecovery', () => {
  it('halts a run whose Stop a dead process left, and the halt names a Stop', async () => {
    const runStop = new RunStop();
    const recovery = new CommandRecovery(
      {
        stoppingKeys: async () => ['KEY-1'],
        listExecuting: async () => [],
        listAccepted: async () => [],
      } as never,
      {} as never,
      runStop,
      () => false,
      () => undefined,
      () => undefined,
    );
    await recovery.recover();
    expect(runStop.halted('KEY-1')).toBe(true);
    expect(runStop.haltOf('KEY-1')).toEqual({ stop: {} });
  });
});
