import { FaketimeVolume } from './faketime-volume';

const ID = 'sha256:0123456789abcdef0123456789abcdef';
const VOLUME = 'swarmloop-faketime-0123456789ab';

function fakeDocker(state: { complete: boolean; volumes: string[]; missing?: boolean; inUse?: string[] }) {
  const calls: string[][] = [];
  const docker = (args: string[]) => {
    calls.push(args);
    const [first, second] = args;
    if (first === 'image') {
      return state.missing ? Promise.reject(new Error('no such image')) : Promise.resolve(`${ID}\n`);
    }
    if (first === 'volume' && second === 'ls') {
      return Promise.resolve(`${state.volumes.join('\n')}\n`);
    }
    if (first === 'volume' && second === 'rm') {
      return (state.inUse ?? []).includes(args[2] ?? '') ? Promise.reject(new Error('in use')) : Promise.resolve('');
    }
    if (first === 'run') {
      const script = args.at(-1) ?? '';
      if (script.startsWith('test -f')) {
        return Promise.resolve(state.complete ? 'yes\n' : 'no\n');
      }
      state.complete = true;
      return Promise.resolve('');
    }
    return Promise.resolve('');
  };
  return { docker, calls };
}

const copies = (calls: string[][]) => calls.filter((call) => (call.at(-1) ?? '').includes('cp -a'));

describe('FaketimeVolume', () => {
  it('copies libfaketime once from the tools image and reuses the volume', async () => {
    const { docker, calls } = fakeDocker({ complete: false, volumes: [] });
    const volume = new FaketimeVolume(docker, 'tools-image');
    const [first, second] = await Promise.all([volume.ensure(), volume.ensure()]);
    expect(first).toBe(VOLUME);
    expect(second).toBe(VOLUME);
    expect(copies(calls)).toHaveLength(1);
    const copy = copies(calls)[0] ?? [];
    expect(copy).toEqual(expect.arrayContaining(['--rm', '--network', 'none', '--user', '0:0', 'tools-image']));
    expect(copy.join(' ')).toContain(`type=volume,src=${VOLUME},dst=/out`);
  });

  it('does not copy again into a complete volume', async () => {
    const { docker, calls } = fakeDocker({ complete: true, volumes: [] });
    await new FaketimeVolume(docker, 'tools-image').ensure();
    expect(copies(calls)).toHaveLength(0);
  });

  it('removes older volumes and keeps one that is in use', async () => {
    const state = {
      complete: true,
      volumes: [VOLUME, 'swarmloop-faketime-aaaaaaaaaaaa', 'swarmloop-faketime-bbbbbbbbbbbb'],
      inUse: ['swarmloop-faketime-bbbbbbbbbbbb'],
    };
    const { docker, calls } = fakeDocker(state);
    await new FaketimeVolume(docker, 'tools-image').ensure();
    const removed = calls.filter((call) => call[1] === 'rm').map((call) => call[2]);
    expect(removed).toEqual(['swarmloop-faketime-aaaaaaaaaaaa', 'swarmloop-faketime-bbbbbbbbbbbb']);
  });

  it('says how to get a missing tools image and tries again next time', async () => {
    const state = { complete: false, volumes: [] as string[], missing: true };
    const { docker } = fakeDocker(state);
    const volume = new FaketimeVolume(docker, 'tools-image');
    await expect(volume.ensure()).rejects.toThrow('image tools-image is missing');
    state.missing = false;
    await expect(volume.ensure()).resolves.toBe(VOLUME);
  });
});
