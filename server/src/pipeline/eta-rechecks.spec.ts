import { FakeClock } from '../core/fake-clock.spec-helpers';
import { EtaRechecks } from './eta-rechecks';

const MIN = 60_000;

describe('EtaRechecks', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  const setup = () => {
    const clock = new FakeClock();
    const at = (minutes: number) => new Date(clock.now() + minutes * MIN).toISOString();
    return { rechecks: new EtaRechecks(clock), at };
  };

  it('calls the function at the armed moment and not before', () => {
    const { rechecks, at } = setup();
    const fire = jest.fn();
    rechecks.arm('run-1', at(10), fire);

    jest.advanceTimersByTime(10 * MIN - 1);
    expect(fire).not.toHaveBeenCalled();

    jest.advanceTimersByTime(1);
    expect(fire).toHaveBeenCalledTimes(1);
  });

  it('replaces the earlier timer of a run when it is armed again', () => {
    const { rechecks, at } = setup();
    const first = jest.fn();
    const second = jest.fn();
    rechecks.arm('run-1', at(10), first);
    rechecks.arm('run-1', at(20), second);

    jest.advanceTimersByTime(30 * MIN);

    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('keeps a timer for each run', () => {
    const { rechecks, at } = setup();
    const fired: string[] = [];
    rechecks.arm('a', at(5), () => fired.push('a'));
    rechecks.arm('b', at(10), () => fired.push('b'));

    jest.advanceTimersByTime(10 * MIN);

    expect(fired).toEqual(['a', 'b']);
  });

  it('calls nothing for a run that was cleared or after it stopped', () => {
    const { rechecks, at } = setup();
    const fire = jest.fn();
    rechecks.arm('a', at(5), fire);
    rechecks.arm('b', at(5), fire);
    rechecks.arm('c', at(5), fire);
    rechecks.clear('a');
    rechecks.stop();

    jest.advanceTimersByTime(10 * MIN);

    expect(fire).not.toHaveBeenCalled();
  });

  it('fires at once for a moment that has passed', () => {
    const { rechecks, at } = setup();
    const fire = jest.fn();
    rechecks.arm('a', at(-5), fire);

    jest.advanceTimersByTime(0);

    expect(fire).toHaveBeenCalledTimes(1);
  });
});
