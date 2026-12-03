import { killedByMemoryCap } from './memory-cap-kill';

const capKill = { exitCode: 137, memoryCapBytes: 8e9, killedBySwarmloop: false, stopped: false };

describe('killedByMemoryCap', () => {
  it('takes exit 137 of a capped container for the cap kill', () => {
    expect(killedByMemoryCap(capKill)).toBe(true);
  });

  it('does not take a kill by swarmloop, such as a timeout, for the cap kill', () => {
    expect(killedByMemoryCap({ ...capKill, killedBySwarmloop: true })).toBe(false);
  });

  it('does not take a kill by a Stop for the cap kill', () => {
    expect(killedByMemoryCap({ ...capKill, stopped: true })).toBe(false);
  });

  it('does not take exit 137 of a container with no cap for the cap kill', () => {
    expect(killedByMemoryCap({ ...capKill, memoryCapBytes: undefined })).toBe(false);
  });

  it('does not take another exit code of a capped container for the cap kill', () => {
    expect(killedByMemoryCap({ ...capKill, exitCode: 143 })).toBe(false);
  });
});
