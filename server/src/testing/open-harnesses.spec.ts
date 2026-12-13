import { closeOpenHarnesses, openHarness } from './open-harnesses';

function fake(name: string, log: string[], fails = false): { close(): Promise<void> } {
  return {
    close: async () => {
      log.push(name);
      if (fails) throw new Error(`${name} did not close`);
    },
  };
}

describe('the owner of the harnesses a test opens', () => {
  it('resolves when a creation failed, as its harness never started', async () => {
    const opened = openHarness(Promise.reject(new Error('boot failed')));
    await expect(opened).rejects.toThrow('boot failed');

    await expect(closeOpenHarnesses()).resolves.toBeUndefined();
  });

  it('waits for a creation that is still pending and then closes its harness', async () => {
    const log: string[] = [];
    let finish: (harness: { close(): Promise<void> }) => void = () => undefined;
    void openHarness(new Promise<{ close(): Promise<void> }>((resolve) => (finish = resolve)));

    const closing = closeOpenHarnesses();
    finish(fake('late', log));
    await closing;

    expect(log).toEqual(['late']);
  });

  it('closes each harness once', async () => {
    const log: string[] = [];
    void openHarness(Promise.resolve(fake('one', log)));
    void openHarness(Promise.resolve(fake('two', log)));

    await closeOpenHarnesses();
    await closeOpenHarnesses();

    expect(log.sort()).toEqual(['one', 'two']);
  });

  it('throws the first close error after it closed the others', async () => {
    const log: string[] = [];
    void openHarness(Promise.resolve(fake('bad', log, true)));
    void openHarness(Promise.resolve(fake('good', log)));

    await expect(closeOpenHarnesses()).rejects.toThrow('bad did not close');

    expect(log.sort()).toEqual(['bad', 'good']);
  });
});
