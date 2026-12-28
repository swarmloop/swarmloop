import { basename } from 'path';
import { writeFiles } from '../../git/repo.spec-helpers';
import { servicesFakes } from '../checks/check-pool.spec-helpers';
import { ServicesFailed } from '../services/failed';
import { keptNeedsFake, manifest, nothingWaits, setup } from './environments.spec-helpers';
import { sharedRepo } from './repo.spec-helpers';
import { RequiredCheckFailed, RequiredCheckRepeated } from './environments';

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
      const again = service.rerun(input, [{ repo: repository, command: 'npm test', tail: '' }], nothingWaits);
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
      await service.rerun(
        { ...input, heldStart: 'step' },
        [{ repo: repository, command: 'npm test', tail: '' }],
        nothingWaits,
      );
      expect(spawned.slice(known)).toHaveLength(1);
      expect(beside.started[0].start).toBe('step');
      expect(sandbox.room.has('step')).toBe(true);
    });

    it('says a services failure once and first, names every command that needed it, and says it repeated on a second visit', async () => {
      let starts = 0;
      const beside = servicesFakes(
        (started) =>
          new ServicesFailed(`service db did not start:\ndocker output ${++starts}`, 'db', {
            repository: basename(started.repo.path),
            commit: started.repo.commit,
            path: 'compose.yaml',
          }),
      );
      const config = { ...manifest, checks: ['npm test', 'npm run lint'], services };
      const { service, input } = setup({ writes: true, beside, config });
      const repository = basename(input.mounts[0].hostPath);
      await service.prepare(input);
      writeFiles(input.mounts[0].hostPath, manifestFile(config));
      const first = (await service.check(input).catch((caught: unknown) => caught)) as RequiredCheckFailed;
      expect(first).toBeInstanceOf(RequiredCheckFailed);
      expect(first).not.toBeInstanceOf(RequiredCheckRepeated);
      expect(first.failed?.map((item) => item.command).sort()).toEqual(['npm run lint', 'npm test']);
      const origin = `repository ${repository}, commit ${beside.started[0]?.repo.commit}, path compose.yaml`;
      const head = `${repository}: the project's services did not build or start, so the checks that need them did not run.\n${origin}\nservice db did not start:\ndocker output `;
      expect(first.message.startsWith(head)).toBe(true);
      expect(first.message.split('service db did not start')).toHaveLength(2);
      expect(first.message).not.toContain('required check failed');
      const again = (await service.check(input).catch((caught: unknown) => caught)) as RequiredCheckRepeated;
      expect(again).toBeInstanceOf(RequiredCheckRepeated);
      expect(
        again.message.startsWith(
          `${repository}: the services failed again on unchanged files after a relaunch\n${origin}\nservice db did not start:\ndocker output `,
        ),
      ).toBe(true);
    });

    it('says a services failure first across repositories, beside an ordinary failed command of another repository, and records both services commands', async () => {
      let starts = 0;
      const beside = servicesFakes(
        (started) =>
          new ServicesFailed(`service db did not start:\ndocker output ${++starts}`, 'db', {
            repository: basename(started.repo.path),
            commit: started.repo.commit,
            path: 'compose.yaml',
          }),
      );
      const config = { ...manifest, checks: ['npm test', 'npm run lint'], services };
      const { service, input, stored } = setup({
        writes: true,
        beside,
        config,
        checkExit: (command) => (command === 'python3 -m unittest' ? 1 : 0),
      });
      // The repository without services is mounted first, so only the sort puts the services failure ahead of it.
      const other = sharedRepo({
        '.swarmloop.json': JSON.stringify({ version: 1, image: 'python:3.12', checks: ['python3 -m unittest'] }),
      });
      const mounts = [{ hostPath: other, containerPath: '/work/other' }, ...input.mounts];
      const repository = basename(input.mounts[0]?.hostPath ?? '');
      await service.prepare(input);
      writeFiles(input.mounts[0]?.hostPath ?? '', manifestFile(config));
      const error = (await service
        .check({ ...input, mounts })
        .catch((caught: unknown) => caught)) as RequiredCheckFailed;
      expect(error).toBeInstanceOf(RequiredCheckFailed);
      const origin = `repository ${repository}, commit ${beside.started[0]?.repo.commit}, path compose.yaml`;
      expect(
        error.message.startsWith(
          `${repository}: the project's services did not build or start, so the checks that need them did not run.\n${origin}\nservice db did not start:\ndocker output `,
        ),
      ).toBe(true);
      expect(error.message.split('service db did not start')).toHaveLength(2);
      expect(error.message.indexOf('service db did not start')).toBeLessThan(
        error.message.indexOf('required check failed'),
      );
      expect(error.message).toContain(`${basename(other)}: required check failed (exit 1):\n$ python3 -m unittest`);
      expect(error.message).not.toContain('npm test');
      expect(
        error.failed
          ?.filter((item) => item.services)
          .map((item) => item.command)
          .sort(),
      ).toEqual(['npm run lint', 'npm test']);
      expect(error.failed?.filter((item) => !item.services).map((item) => item.command)).toEqual([
        'python3 -m unittest',
      ]);
      const recorded = JSON.parse(stored.find((item) => item.kind === `checks_fail:${repository}`)?.body ?? '{}');
      expect((recorded.commands as string[]).sort()).toEqual(['npm run lint', 'npm test']);
    });

    it('starts for each check the services it selects, and a rerun starts those of its check', async () => {
      const beside = servicesFakes();
      const checks = [{ run: 'npm test', services: [] }, { run: 'npm run lint', services: ['cache'] }, 'npm run build'];
      const config = { ...manifest, checks, services: { compose: 'compose.yaml', use: { db: {}, cache: {} } } };
      const { service, input, spawned } = setup({ writes: true, beside, config });
      const repo = basename(input.mounts[0].hostPath);
      await service.prepare(input);
      writeFiles(input.mounts[0].hostPath, manifestFile(config));
      await service.check(input);
      // The check with an empty list starts nothing; the listed one starts only its service, and the one without the key all.
      expect(beside.started.map((item) => item.selected).sort()).toEqual([['cache'], ['db', 'cache']]);
      expect(spawned.find((launch) => launch.project?.shell === 'npm test')?.network).toBeUndefined();
      expect(spawned.find((launch) => launch.project?.shell === 'npm run lint')?.network).toBe('swarmloop-check-r1-1');
      await service.rerun(input, [{ repo, command: 'npm run lint', tail: '' }], nothingWaits);
      expect(beside.started.at(-1)?.selected).toEqual(['cache']);
    });

    it('says a services failure once for the checks that selected services, and not for a check that lists none', async () => {
      const beside = servicesFakes(
        (started) =>
          new ServicesFailed('service cache did not start:\ndocker output', 'cache', {
            repository: basename(started.repo.path),
            commit: started.repo.commit,
            path: 'compose.yaml',
          }),
      );
      const checks = [{ run: 'npm test', services: [] }, { run: 'npm run lint', services: ['cache'] }, 'npm run build'];
      const config = { ...manifest, checks, services: { compose: 'compose.yaml', use: { db: {}, cache: {} } } };
      const { service, input } = setup({ writes: true, beside, config });
      await service.prepare(input);
      writeFiles(input.mounts[0].hostPath, manifestFile(config));
      const error = (await service.check(input).catch((caught: unknown) => caught)) as RequiredCheckFailed;
      expect(error).toBeInstanceOf(RequiredCheckFailed);
      expect(error.failed?.map((item) => item.command).sort()).toEqual(['npm run build', 'npm run lint']);
      expect(error.message.split('service cache did not start')).toHaveLength(2);
    });

    it('runs a command that failed again beside the services of the changed files', async () => {
      const beside = servicesFakes();
      const { service, input, spawned } = setup({ writes: true, beside, config: { ...manifest, services } });
      const repo = basename(input.mounts[0].hostPath);
      await service.prepare(input);
      const known = spawned.length;
      await service.rerun(input, [{ repo, command: 'npm test', tail: '' }], nothingWaits);
      expect(spawned.slice(known)).toHaveLength(1);
      expect(spawned.at(-1)).toMatchObject({ network: 'swarmloop-check-r1-1', project: { shell: 'npm test' } });
      expect(spawned.at(-1)?.project?.services).toBeDefined();
      expect(beside.events).toEqual(['network up', 'services up', 'services down', 'network down']);
    });
  });
});
