import { basename } from 'path';
import { writeFiles } from '../../git/repo.spec-helpers';
import { servicesFakes } from '../checks/check-pool.spec-helpers';
import { keptNeedsFake, manifest, setup } from './environments.spec-helpers';

describe('ProjectEnvironments checks', () => {
  describe("with the project's services", () => {
    const services = { compose: 'compose.yaml', use: { db: {} } };
    const manifestFile = (config: unknown) => ({ '.swarmloop.json': JSON.stringify(config) });

    it('starts the services the changed files name, read at the tree of those files, beside a check command', async () => {
      const beside = servicesFakes();
      const { service, input, spawned } = setup({ writes: true, beside });
      await service.prepare(input);
      writeFiles(input.mounts[0].hostPath, manifestFile({ ...manifest, services }));
      await service.check(input);
      expect(beside.started).toHaveLength(1);
      expect(beside.started[0]).toMatchObject({
        services,
        repo: { path: input.mounts[0].hostPath, commit: expect.stringMatching(/^[0-9a-f]{40}$/) as string },
      });
      const check = spawned.find((launch) => launch.project?.shell === 'npm test');
      expect(check).toMatchObject({ network: 'swarmloop-check-r1-1', project: { services: expect.anything() } });
      expect(beside.events).toEqual(['network up', 'services up', 'services down', 'network down']);
    });

    it('starts none when the changed files drop the services the base names', async () => {
      const beside = servicesFakes();
      const { service, input, spawned } = setup({ writes: true, beside, config: { ...manifest, services } });
      await service.prepare(input);
      writeFiles(input.mounts[0].hostPath, manifestFile(manifest));
      await service.check(input);
      expect(beside.events).toEqual([]);
      expect(spawned.find((launch) => launch.project?.shell === 'npm test')?.network).toBeUndefined();
    });

    it('loads the kept needs of every check and service of a pass once, and a second pass finds them held', async () => {
      const needs = keptNeedsFake();
      const checks = ['npm test', { run: 'npm run lint', name: 'lint' }];
      const { service, input } = setup({
        writes: true,
        beside: servicesFakes(),
        keptNeeds: needs,
        config: { ...manifest, checks, services: { compose: 'compose.yaml', use: { db: {}, cache: {} } } },
      });
      const repository = basename(input.mounts[0].hostPath);
      await service.prepare(input);
      const setups = needs.loaded.length;
      await service.check(input);
      expect(needs.loaded.slice(setups)).toEqual([
        { repository, kind: 'check', name: 'npm test' },
        { repository, kind: 'check', name: 'lint' },
        { repository, kind: 'service', name: 'db' },
        { repository, kind: 'service', name: 'cache' },
      ]);
      await service.check(input);
      expect(needs.loaded).toHaveLength(setups + 4);
    });

    it('loads the kept needs of a rerun once, and waits for the memory of the command and its services', async () => {
      const GB = 1024 ** 3;
      const needs = keptNeedsFake();
      const beside = servicesFakes();
      const { service, input, sandbox, spawned, live } = setup({
        writes: true,
        beside,
        keptNeeds: needs,
        config: { ...manifest, services: { compose: 'compose.yaml', use: { db: {}, cache: {} } } },
      });
      const repository = basename(input.mounts[0].hostPath);
      await service.prepare(input);
      const known = { loaded: needs.loaded.length, spawned: spawned.length };
      // 4 GB of room, 3 GB of it taken: the check (1 GB) and its two services (1 GB each) need 3 GB.
      sandbox.room.useSize(() => ({ totalBytes: 4 * GB, cpus: 8 }));
      sandbox.room.enter('other', { memoryBytes: 3 * GB, cpus: 0 }, 'agent');
      const waiting = new Promise<void>((resolve) =>
        live.log.mockImplementation((line: { body: string }) => line.body.includes('waiting for memory') && resolve()),
      );
      const again = service.rerun(input, [{ repo: repository, command: 'npm test', tail: '' }]);
      await waiting;
      expect(needs.loaded.slice(known.loaded)).toEqual([
        { repository, kind: 'check', name: 'npm test' },
        { repository, kind: 'service', name: 'db' },
        { repository, kind: 'service', name: 'cache' },
      ]);
      expect(live.log).toHaveBeenCalledWith({
        key: 'r1',
        step: 'implement',
        body: 'waiting for memory: needs 3.0 GB, 1.0 GB free\n',
      });
      expect(spawned).toHaveLength(known.spawned);
      expect(beside.started).toHaveLength(0);
      sandbox.room.leave('other');
      await again;
      expect(spawned.at(-1)).toMatchObject({ project: { shell: 'npm test' } });
      expect(beside.started).toHaveLength(1);
      expect(beside.started[0].start).toEqual(expect.any(String));
    });

    it('runs a command again inside the start its step holds, though it does not fit beside it, and leaves that start', async () => {
      const GB = 1024 ** 3;
      const beside = servicesFakes();
      const { service, input, sandbox, spawned } = setup({
        writes: true,
        beside,
        keptNeeds: keptNeedsFake(),
        config: { ...manifest, services: { compose: 'compose.yaml', use: { db: {}, cache: {} } } },
      });
      const repository = basename(input.mounts[0].hostPath);
      await service.prepare(input);
      const known = spawned.length;
      // The step's agent and services hold 3 of the 4 GB; the check and its two services need 3 GB more.
      sandbox.room.useSize(() => ({ totalBytes: 4 * GB, cpus: 8 }));
      sandbox.room.enter('step', { memoryBytes: 3 * GB, cpus: 0 }, 'agent');
      await service.rerun({ ...input, heldStart: 'step' }, [{ repo: repository, command: 'npm test', tail: '' }]);
      expect(spawned.slice(known)).toHaveLength(1);
      expect(beside.started[0].start).toBe('step');
      expect(sandbox.room.has('step')).toBe(true);
    });

    it('runs a command that failed again beside the services of the changed files', async () => {
      const beside = servicesFakes();
      const { service, input, spawned } = setup({ writes: true, beside, config: { ...manifest, services } });
      const repo = basename(input.mounts[0].hostPath);
      await service.prepare(input);
      const known = spawned.length;
      await service.rerun(input, [{ repo, command: 'npm test', tail: '' }]);
      expect(spawned.slice(known)).toHaveLength(1);
      expect(spawned.at(-1)).toMatchObject({ network: 'swarmloop-check-r1-1', project: { shell: 'npm test' } });
      expect(spawned.at(-1)?.project?.services).toBeDefined();
      expect(beside.events).toEqual(['network up', 'services up', 'services down', 'network down']);
    });
  });
});
