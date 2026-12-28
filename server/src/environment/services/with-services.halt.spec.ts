import { settleAfterHalt } from '../../testing/halt-clock.spec-helpers';
import { haltingWorld, type HangAt } from './with-services.spec-helpers';

jest.mock('./call/handler');
jest.mock('./repository-paths');
jest.mock('../image/project-image', () => ({
  ...jest.requireActual('../image/project-image'),
  resolveProjectImage: jest.fn(),
}));

const WAITS: [string, HangAt][] = [
  ['the compose read', 'read'],
  ['an image pull', 'pull'],
  ['an image build', 'build'],
  ['a volume fill', 'fill'],
  ['the copy of a service’s code', 'code'],
  ['the clock file of a service', 'clock'],
  ['the copy of a file into a service', 'copy'],
  ['docker create', 'create'],
  ['docker start', 'start'],
  ['the ready loop pause', 'pause'],
  ['a ready probe', 'probe'],
  ['the read of the log of a failed service', 'log'],
];

describe('a halt in the start of a project’s services', () => {
  beforeEach(() => jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] }));
  afterEach(() => jest.useRealTimers());

  it.each(WAITS)(
    'leaves within 10 s of a halt in %s, with no container, volume or network left',
    async (_what, hang) => {
      const world = haltingWorld(hang);
      const started = world.start();
      await world.hung;
      const reason = new Error('the run is stopped');
      const { value } = await settleAfterHalt(world.halt, reason, started);
      expect(value).toBe(reason);
      expect([...world.containers]).toEqual([]);
      expect([...world.volumes.keys()]).toEqual([]);
      expect([...world.networks]).toEqual([]);
    },
  );
});
