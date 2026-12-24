import { mkdirSync, readdirSync, readFileSync, realpathSync, symlinkSync } from 'fs';
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { basename, join } from 'path';
import { ERROR_CODES } from '../../contract/reasons/error-codes';
import { SwarmloopError } from '../../core/errors/swarmloop-error';
import { imageName } from '../images/image-resolver';
import { SandboxService } from '../sandbox.service';
import { parseDockerStats } from '../containers/docker-stats';
import type { SandboxLaunch } from './launch';
import { packageRegistries, setupHosts } from './hosts';
import { home, launch } from './launch.spec-helpers';
import { runTmpDir } from '../mounts/run-tmp';
import {
  agentStateDir,
  containerName,
  mountsForRun,
  resolveDaemonPath,
  sandboxArgs,
  sandboxEngine,
  sandboxUserId,
  stepContainers,
} from './launch';

describe('sandbox launch', () => {
  describe('sign-in hosts', () => {
    it('lets a launch reach the hosts the CLI sign-in of its runtime needs, when it lists them', () => {
      const hosts = ['claude.ai', 'platform.claude.com', 'console.anthropic.com'];
      expect(() => sandboxArgs(launch({ runtime: 'claude', allowHosts: hosts }), home, '')).not.toThrow();
    });

    it('still refuses a host that is neither a registry nor a model or sign-in host', () => {
      expect(() => sandboxArgs(launch({ allowHosts: ['example.com'] }), home, '')).toThrow('production host');
    });
  });

  describe('machine limits', () => {
    it('gives every container a lower CPU weight than the default', () => {
      const args = sandboxArgs(launch(), home, '');
      expect(args[args.indexOf('--cpu-shares') + 1]).toBe('256');
    });

    it('gives agent, check command and setup launches the same lower CPU weight', () => {
      const project = {
        image: 'swarmloop-env-demo:0123456789ab',
        cliVolume: 'swarmloop-cli-claude-0123456789ab',
        path: '/usr/local/bin:/usr/bin:/bin',
        certFile: true,
        caches: [],
        shell: 'npm test',
      };
      const launches = [
        launch(),
        launch({ step: 'checks', runtime: 'claude', command: [], project }),
        launch({
          step: 'setup',
          runtime: 'claude',
          command: [],
          allowHosts: ['pub.dev'],
          project: { ...project, shell: 'npm ci' },
          manifestHosts: { hosts: ['pub.dev'], origins: [] },
        }),
      ];
      for (const item of launches) {
        const args = sandboxArgs(item, home, '');
        expect(args[args.indexOf('--cpu-shares') + 1]).toBe('256');
      }
    });

    it('leaves the server and dashboard services at the default CPU weight', () => {
      const root = join(__dirname, '..', '..', '..', '..');
      for (const file of ['compose.yml', 'compose.override.yml']) {
        const services = readFileSync(join(root, file), 'utf8').split(/^services:\n/m)[1] ?? '';
        const blocks = services.split(/^(?= {2}[\w-]+:\s*$)/m);
        for (const name of ['server', 'dashboard']) {
          const block = blocks.find((item) => item.startsWith(`  ${name}:`)) ?? '';
          if (file === 'compose.yml') expect(block).not.toBe('');
          expect(block).not.toMatch(/^\s+(cpu_shares|cpus):/m);
        }
      }
    });

    describe('cores', () => {
      const project = {
        image: 'swarmloop-env-demo:0123456789ab',
        cliVolume: 'swarmloop-cli-claude-0123456789ab',
        path: '/usr/local/bin:/usr/bin:/bin',
        certFile: true,
        caches: [],
      };
      const cores = (patch: Partial<SandboxLaunch>): string | undefined => {
        const args = sandboxArgs(launch(patch), home, '');
        return args.includes('--cpuset-cpus') ? args[args.indexOf('--cpuset-cpus') + 1] : undefined;
      };
      const withCores = (slice: number[]): string | undefined =>
        cores({ command: [], project: { ...project, shell: 'npm test' }, cpuSlice: { cores: slice } });

      it('gives a container the cores of its slice as a run, a single core or a list', () => {
        expect([[0, 1, 2, 3], [6], [0, 1, 4]].map(withCores)).toEqual(['0-3', '6', '0-1,4']);
      });

      it('gives a check the weight of 1024 and its cores, an agent and a setup 256 and their slice', () => {
        const shares = (patch: Partial<SandboxLaunch>): string => {
          const args = sandboxArgs(launch(patch), home, '');
          return args[args.indexOf('--cpu-shares') + 1] ?? '';
        };
        const checkLaunch = {
          command: [],
          project: { ...project, shell: 'npm test' },
          checkPlace: 1,
          cpuSlice: { cores: [4, 5, 6, 7] },
        };
        const setupLaunch = {
          step: 'setup',
          command: [],
          project: { ...project, shell: 'npm ci' },
          cpuSlice: { cores: [0, 1, 2, 3] },
        };
        const agentLaunch = { project, cpuSlice: { cores: [0, 1, 2, 3] } };
        expect([shares(checkLaunch), cores(checkLaunch)]).toEqual(['1024', '4-7']);
        expect([shares(setupLaunch), cores(setupLaunch)]).toEqual(['256', '0-3']);
        expect([shares(agentLaunch), cores(agentLaunch)]).toEqual(['256', '0-3']);
      });

      it('gives a check, an agent and a setup with unknown cores no cores and 256', () => {
        const unknown = [
          { command: [], project: { ...project, shell: 'npm test' }, checkPlace: 1 },
          { project },
          { step: 'setup', command: [], project: { ...project, shell: 'npm ci' } },
        ];
        for (const patch of unknown) {
          const args = sandboxArgs(launch(patch), home, '');
          expect(args).not.toContain('--cpuset-cpus');
          expect(args[args.indexOf('--cpu-shares') + 1]).toBe('256');
          expect(args).toEqual(sandboxArgs(launch({ ...patch, checkPlace: undefined }), home, ''));
        }
      });

      it('leaves a container outside a project image and a container with unknown cores as they are', () => {
        expect(cores({ cpuSlice: { cores: [0, 1] } })).toBeUndefined();
        expect(sandboxArgs(launch({ cpuSlice: { cores: [0, 1] } }), home, '')).toEqual(sandboxArgs(launch(), home, ''));
        expect(cores({ project })).toBeUndefined();
      });
    });

    it('caps the memory only when a cap is given', () => {
      expect(sandboxArgs(launch(), home, '')).not.toContain('--memory');
      const args = sandboxArgs(launch({ memoryCapBytes: 6 * 1024 ** 3 }), home, '');
      expect(args[args.indexOf('--memory') + 1]).toBe('6442450944b');
    });
  });

  describe('run labels', () => {
    it('labels every run container with its run, step and attempt', () => {
      const labels = (args: string[]) => args.filter((arg, index) => args[index - 1] === '--label');
      const project = {
        image: 'swarmloop-env-demo:0123456789ab',
        cliVolume: 'swarmloop-cli-claude-0123456789ab',
        path: '/usr/local/bin:/usr/bin:/bin',
        certFile: true,
        caches: [],
      };
      const cases = [
        launch(),
        launch({ step: 'setup', runtime: 'claude', command: [], project: { ...project, shell: 'npm ci' } }),
        launch({ step: 'checks', runtime: 'claude', command: [], project: { ...project, shell: 'npm test' } }),
        launch({ step: 'code-review-security' }),
        launch({ step: 'report' }),
      ];
      for (const given of cases) {
        expect(labels(sandboxArgs(given, home, ''))).toEqual([
          'swarmloop.run=PROJ-1',
          `swarmloop.step=${given.step}`,
          `swarmloop.attempt=${given.attemptId}`,
        ]);
      }
    });

    it('labels a container whose result the server cannot read after a restart, and no other', () => {
      const labels = (args: string[]) => args.filter((arg, index) => args[index - 1] === '--label');
      expect(labels(sandboxArgs(launch({ resultLost: true }), home, ''))).toContain('swarmloop.result=lost');
      expect(labels(sandboxArgs(launch(), home, ''))).not.toContain('swarmloop.result=lost');
    });
  });

  describe('container runtime', () => {
    it('uses the configured runtime, such as gVisor, and the default without one', () => {
      const given = launch({ allowHosts: [] });
      expect(sandboxArgs(given, home, 'runsc').slice(0, 4)).toEqual(['run', '--rm', '--runtime', 'runsc']);
      expect(sandboxArgs(given, home, '')).not.toContain('--runtime');
    });

    it('refuses a value that is not a runtime name', () => {
      expect(() => sandboxEngine('runsc --privileged')).toThrow(SwarmloopError);
      expect(sandboxEngine(' runsc ')).toBe('runsc');
    });
  });

  describe('behind the egress proxy', () => {
    it('joins the internal network at its address and gets the proxy settings', () => {
      const args = sandboxArgs(launch({ allowHosts: ['*.cursor.sh'], egress: { ip: '198.18.3.3' } }), home);
      const text = args.join(' ');
      expect(text).toContain('--network swarmloop-sandbox --ip 198.18.3.3 --dns 198.18.0.2');
      expect(text).toContain('HTTPS_PROXY=http://198.18.0.2:3128');
      expect(text).not.toContain('swarmloop-registry');
    });

    it('accepts the proxy base URL only behind the proxy and only with its exact value', () => {
      const env = [
        { name: 'ANTHROPIC_API_KEY', value: 'sk-ant-placeholder' },
        { name: 'ANTHROPIC_BASE_URL', value: 'http://198.18.0.2:3129' },
      ];
      const behind = launch({ runtime: 'claude', command: ['claude'], allowHosts: ['api.anthropic.com'], env });
      expect(sandboxArgs({ ...behind, egress: { ip: '198.18.3.3' } }, home).join(' ')).toContain(
        'ANTHROPIC_BASE_URL=http://198.18.0.2:3129',
      );
      expect(() => sandboxArgs(behind, home)).toThrow(SwarmloopError);
      const elsewhere = [env[0], { name: 'ANTHROPIC_BASE_URL', value: 'https://evil.example' }];
      expect(() => sandboxArgs({ ...behind, env: elsewhere, egress: { ip: '198.18.3.3' } }, home)).toThrow(
        SwarmloopError,
      );
    });

    it('passes a name in unsetEnv empty and refuses a name that is not an env name', () => {
      const claude = launch({ runtime: 'claude', command: ['claude'] });
      const args = sandboxArgs({ ...claude, unsetEnv: ['CLAUDE_CODE_EFFORT_LEVEL'] }, home, '');
      expect(args[args.indexOf('CLAUDE_CODE_EFFORT_LEVEL=') - 1]).toBe('--env');
      expect(sandboxArgs(claude, home, '').join(' ')).not.toContain('CLAUDE_CODE_EFFORT_LEVEL');
      expect(() => sandboxArgs({ ...claude, unsetEnv: ['x=1'] }, home, '')).toThrow('sandbox env is not allowed');
    });

    it('refuses an address outside the sandbox range', () => {
      expect(() => sandboxArgs(launch({ allowHosts: ['*.cursor.sh'], egress: { ip: '198.18.0.2' } }), home)).toThrow(
        SwarmloopError,
      );
    });

    it('matches a vendor host against its wildcard and nothing else', () => {
      expect(() => sandboxArgs(launch({ allowHosts: ['api2.cursor.sh'] }), home)).not.toThrow();
      expect(() => sandboxArgs(launch({ allowHosts: ['cursor.sh.evil.com'] }), home)).toThrow(SwarmloopError);
    });
  });

  it('refuses a /tmp mount on a launch that runs no project command', () => {
    const tmp = { hostPath: '/tmp/worktrees/.tmp/PROJ-1/research', containerPath: '/tmp' };
    expect(() => sandboxArgs({ ...launch(), tmp }, home)).toThrow('sandbox /tmp is not allowed');
  });

  it('mounts only the worktree, with no egress and no host credentials', () => {
    const args = sandboxArgs(launch(), home);
    expect(args).toContain('--network');
    expect(args[args.indexOf('--network') + 1]).toBe('none');
    expect(args).toContain('--user');
    expect(args[args.indexOf('--user') + 1]).toBe('501:501');
    expect(args).toContain('/home/sandbox:rw,nosuid,nodev,size=64m,uid=501,gid=501,mode=700');
    expect(args).toContain('/tmp:rw,nosuid,nodev,size=64m,mode=1777');
    expect(args.join(' ')).toContain('type=bind,src=/tmp/worktrees/PROJ-1/demo,dst=/work/demo,readonly=false');
    expect(args).not.toContain('--privileged');
    expect(args).not.toContain('host');
    expect(args.join('\n')).not.toContain('docker.sock');
    expect(args).not.toContain('-e');
    expect(args).not.toContain('--env');
    const imageAt = args.indexOf(imageName('agent-cursor'));
    expect(args[imageAt + 1]).toBe('agent');
  });

  it('gives each step its own home and keeps the shell on the run directory', () => {
    expect(agentStateDir('/app', 'PROJ-12--3')).toBe('/app/data/runs/PROJ-12--3/agent-state');
    expect(agentStateDir('/app', 'PROJ-12--3', 'code-review-security')).toBe(
      '/app/data/runs/PROJ-12--3/agent-state/code-review-security',
    );
    expect(() => agentStateDir('/app', 'PROJ-12--3', '../security')).toThrow(SwarmloopError);
  });

  it('takes the longest key a run can have and a part of a long epic, and refuses one past it', () => {
    const longest = `${'a'.repeat(49)}-${'b'.repeat(41)}`;
    const part = 'every-operation-has-a-query-budget-my1wbtzi-backlog-pass-snapshot';
    for (const key of [longest, part]) {
      expect(agentStateDir('/app', key)).toBe(`/app/data/runs/${key}/agent-state`);
      expect(agentStateDir('/app', key, 'research')).toBe(`/app/data/runs/${key}/agent-state/research`);
    }
    for (const key of ['a'.repeat(92), '', '.', '..', 'a/b', 'a\\b']) {
      expect(() => agentStateDir('/app', key)).toThrow(SwarmloopError);
    }
  });

  it('names a container after its key and step, the same as before for a key that fit', () => {
    const part = 'every-operation-has-a-query-budget-my1wbtzi-backlog-pass-snapshot';
    expect(containerName('PROJ-1', 'implement')).toBe('swarmloop-proj-1-implement');
    expect(containerName(part, 'research')).toBe(`swarmloop-${part}-research`);
  });

  it('gives the part of a long epic every name one launch makes from its key', () => {
    const key = 'every-operation-has-a-query-budget-my1wbtzi-backlog-pass-snapshot';
    expect(key).toHaveLength(65);
    expect(agentStateDir('/app', key, 'plan')).toBe(`/app/data/runs/${key}/agent-state/plan`);
    expect(runTmpDir('/app', key, 'plan')).toBe(`/app/worktrees/.tmp/${key}/plan`);
    expect(containerName(key, 'research')).toBe(`swarmloop-${key}-research`);
  });

  it('matches a step container and its reviewers without a longer sibling key', () => {
    const base = 'swarmloop-proj-1--3-code-review';
    expect(
      stepContainers(base, [
        base,
        `${base}-security`,
        'swarmloop-proj-1--30-code-review',
        'swarmloop-proj-1--3-implement',
      ]),
    ).toEqual([base, `${base}-security`]);
  });

  it('binds the feature home and attaches stdin when asked', () => {
    const args = sandboxArgs(launch({ statePath: '/tmp/agent-state/PROJ-1', stdin: true }), home);
    expect(args.join(' ')).toContain('type=bind,src=/tmp/agent-state/PROJ-1,dst=/home/sandbox,readonly=false');
    expect(args.join(' ')).not.toContain('/home/sandbox:rw,nosuid');
    expect(args).toContain('-i');
    expect(() => sandboxArgs(launch({ statePath: home }), home)).toThrow(SwarmloopError);
  });

  it('mounts the feature home from a volume subpath or a daemon path of its state mount', () => {
    const statePath = '/app/data/agent-state/PROJ-1';
    const state = { hostPath: statePath, containerPath: '/home/sandbox', readonly: false };
    const volume = sandboxArgs(
      launch({
        statePath,
        stateMount: { ...state, volume: 'swarmloop-data', volumeSubpath: 'agent-state/PROJ-1' },
      }),
      home,
    );
    expect(volume.join(' ')).toContain(
      'type=volume,src=swarmloop-data,volume-subpath=agent-state/PROJ-1,dst=/home/sandbox,readonly=false',
    );
    const bind = sandboxArgs(
      launch({ statePath, stateMount: { ...state, daemonPath: '/Users/dev/agent-state/PROJ-1' } }),
      home,
    );
    expect(bind.join(' ')).toContain('type=bind,src=/Users/dev/agent-state/PROJ-1,dst=/home/sandbox,readonly=false');
    expect(() =>
      sandboxArgs(launch({ statePath, stateMount: { ...state, volume: 'bad name', volumeSubpath: 'a' } }), home),
    ).toThrow(SwarmloopError);
    expect(() => sandboxArgs(launch({ statePath, stateMount: { ...state, daemonPath: home } }), home)).toThrow(
      SwarmloopError,
    );
  });

  it('mounts only the target directory for a third-party path', () => {
    const root = mkdtempSync(join(tmpdir(), 'swarmloop-mounts-'));
    mkdirSync(join(root, 'beta'));
    mkdirSync(join(root, 'alpha'));
    const target = join(root, 'target');
    mkdirSync(target);
    expect(mountsForRun(root, null).map((mount) => mount.containerPath)).toEqual([
      '/work/alpha',
      '/work/beta',
      '/work/target',
    ]);
    expect(mountsForRun(root, target)).toEqual([{ hostPath: target, containerPath: '/work' }]);
  });

  it('gives the daemon the host path behind a container symlink', () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'swarmloop-daemon-')));
    const checkouts = join(root, 'checkouts');
    const link = join(root, 'worktrees', 'run-1');
    mkdirSync(join(checkouts, 'run-1'), { recursive: true });
    mkdirSync(join(root, 'worktrees'));
    symlinkSync(join(checkouts, 'run-1'), link);
    expect(resolveDaemonPath(link, [{ destination: checkouts, source: '/Users/dev/www' }])).toBe(
      '/Users/dev/www/run-1',
    );
    expect(resolveDaemonPath('/tmp/worktrees/PROJ-1', [])).toBe('/tmp/worktrees/PROJ-1');
    expect(
      resolveDaemonPath('/app/data/agent-state/PROJ-1', [
        { destination: '/app/data', source: '/Users/dev/www/swarmloop/data' },
      ]),
    ).toBe('/Users/dev/www/swarmloop/data/agent-state/PROJ-1');
  });

  it('uses the daemon path for a bind and a volume name for a shared disk', () => {
    const bind = sandboxArgs(
      launch({
        mounts: [{ hostPath: '/data/checkout', daemonPath: '/builds/group/project', containerPath: '/work' }],
        workRoots: ['/data/checkout'],
      }),
      home,
    );
    expect(bind.join(' ')).toContain('type=bind,src=/builds/group/project,dst=/work,readonly=false');
    expect(bind.join(' ')).not.toContain('src=/data/checkout');
    const volume = sandboxArgs(
      launch({
        mounts: [
          { hostPath: '/data/clones/other', volume: 'swarmloop-clones', containerPath: '/work', readonly: true },
        ],
      }),
      home,
    );
    expect(volume.join(' ')).toContain('type=volume,src=swarmloop-clones,dst=/work,readonly=true');
    expect(() =>
      sandboxArgs(
        launch({
          mounts: [
            {
              hostPath: '/data/clones/other',
              volume: 'swarmloop-clones',
              daemonPath: '/builds/other',
              containerPath: '/work',
            },
          ],
        }),
        home,
      ),
    ).toThrow('sandbox mount is not allowed');
  });

  it('refuses a mount of a .env or docker.sock file', () => {
    const mountOf = (hostPath: string) => launch({ mounts: [{ hostPath, containerPath: '/work/demo' }] });
    expect(() => sandboxArgs(mountOf('/tmp/worktrees/PROJ-1/demo/.env'), home)).toThrow('sandbox mount is not allowed');
    expect(() => sandboxArgs(mountOf('/tmp/worktrees/PROJ-1/demo/docker.sock'), home)).toThrow(
      'sandbox mount is not allowed',
    );
    expect(() => sandboxArgs(mountOf('/tmp/worktrees/PROJ-1/demo/notes'), home)).not.toThrow();
  });

  describe('volume subpath mounts', () => {
    const subpathLaunch = (patch: Record<string, unknown>) =>
      launch({
        mounts: [
          {
            hostPath: '/tmp/worktrees/r1/demo',
            volume: 'swarmloop-worktrees',
            volumeSubpath: 'r1/demo',
            containerPath: '/work/demo',
            ...patch,
          },
        ],
      });

    it('mounts the folder of a volume by its subpath, read-write or read-only', () => {
      const write = sandboxArgs(subpathLaunch({}), home).filter((arg) => arg.includes('dst=/work/demo'));
      expect(write).toEqual([
        'type=volume,src=swarmloop-worktrees,volume-subpath=r1/demo,dst=/work/demo,readonly=false',
      ]);
      const read = sandboxArgs(subpathLaunch({ readonly: true }), home).filter((arg) => arg.includes('dst=/work/demo'));
      expect(read).toEqual(['type=volume,src=swarmloop-worktrees,volume-subpath=r1/demo,dst=/work/demo,readonly=true']);
    });

    it('mounts the whole volume without a subpath argument', () => {
      const whole = subpathLaunch({ hostPath: '/tmp/worktrees', volumeSubpath: '', containerPath: '/work' });
      const mounts = sandboxArgs(whole, home).filter((arg) => arg.includes('dst=/work,'));
      expect(mounts).toEqual(['type=volume,src=swarmloop-worktrees,dst=/work,readonly=false']);
    });

    it.each(['../x', 'r1/../x', '/r1', 'r1,x', 'r1 x'])('refuses the subpath %s', (volumeSubpath) => {
      expect(() => sandboxArgs(subpathLaunch({ volumeSubpath }), home)).toThrow('sandbox mount is not allowed');
    });

    it('refuses a subpath mount of a folder outside the work roots', () => {
      expect(() => sandboxArgs(subpathLaunch({ hostPath: '/srv/other' }), home)).toThrow(
        'sandbox mount is not allowed',
      );
    });
  });

  describe('work mounts', () => {
    it('refuses a /work mount from outside the allowed roots, and lets the brief and worktrees through', () => {
      const outside = launch({ mounts: [{ hostPath: '/srv/other-repo', containerPath: '/work' }] });
      expect(() => sandboxArgs(outside, home)).toThrow('sandbox mount is not allowed');
      const named = launch({ mounts: [{ hostPath: '/srv/other-repo', containerPath: '/work/other' }] });
      expect(() => sandboxArgs(named, home)).toThrow('sandbox mount is not allowed');
      const brief = launch({
        mounts: [
          { hostPath: '/tmp/worktrees/PROJ-1/demo', containerPath: '/work/demo' },
          { hostPath: '/data/briefs/PROJ-1', containerPath: '/work/brief', readonly: true },
        ],
      });
      expect(() => sandboxArgs(brief, home)).not.toThrow();
    });

    it('lets exactly the empty work folder through at /work', () => {
      const emptyWork = '/app/data/empty-work';
      const mount = (hostPath: string, containerPath: string, daemonPath?: string) =>
        launch({ emptyWork, mounts: [{ hostPath, containerPath, daemonPath }] });
      const plain = sandboxArgs(mount(emptyWork, '/work'), home);
      expect(plain.join(' ')).toContain('dst=/work,');
      const mapped = sandboxArgs(mount(emptyWork, '/work', '/Users/dev/www/swarmloop/data/empty-work'), home);
      expect(mapped.join(' ')).toContain('src=/Users/dev/www/swarmloop/data/empty-work,dst=/work,');
      expect(() => sandboxArgs(mount(emptyWork, '/work/demo'), home)).toThrow('sandbox mount is not allowed');
      expect(() => sandboxArgs(mount(`${emptyWork}/sub`, '/work'), home)).toThrow('sandbox mount is not allowed');
      expect(() => sandboxArgs(mount(`${emptyWork}-2`, '/work'), home)).toThrow('sandbox mount is not allowed');
    });

    it('lets the read-only attachments folder of a run through and refuses it writable', () => {
      const files = (readonly: boolean) =>
        launch({
          mounts: [{ hostPath: '/data/runs/PROJ-1/attachments', containerPath: '/work/brief/attachments', readonly }],
        });
      expect(sandboxArgs(files(true), home).join(' ')).toContain('dst=/work/brief/attachments,readonly=true');
      expect(() => sandboxArgs(files(false), home)).toThrow('sandbox mount is not allowed');
    });

    it('lets the read-only images folder of a run through and refuses it writable', () => {
      const pictures = (readonly: boolean) =>
        launch({
          mounts: [{ hostPath: '/data/runs/PROJ-1/images', containerPath: '/work/brief/images', readonly }],
        });
      expect(sandboxArgs(pictures(true), home).join(' ')).toContain('dst=/work/brief/images,readonly=true');
      expect(() => sandboxArgs(pictures(false), home)).toThrow('sandbox mount is not allowed');
    });

    it('refuses any other path under the brief', () => {
      const under = (containerPath: string) =>
        launch({ mounts: [{ hostPath: '/data/runs/PROJ-1/other', containerPath, readonly: true }] });
      expect(() => sandboxArgs(under('/work/brief/other'), home)).toThrow('sandbox mount is not allowed');
      expect(() => sandboxArgs(under('/work/brief/attachments/sub'), home)).toThrow('sandbox mount is not allowed');
    });

    it('lets the read-only attachments and images folders of an epic through and refuses them writable', () => {
      const epic = (folder: string, readonly: boolean) =>
        launch({
          mounts: [
            { hostPath: `/data/runs/EPIC-1/${folder}`, containerPath: `/work/brief/epics/EPIC-1/${folder}`, readonly },
          ],
        });
      for (const folder of ['attachments', 'images']) {
        expect(sandboxArgs(epic(folder, true), home).join(' ')).toContain(
          `dst=/work/brief/epics/EPIC-1/${folder},readonly=true`,
        );
        expect(() => sandboxArgs(epic(folder, false), home)).toThrow('sandbox mount is not allowed');
      }
    });

    it("refuses any other path under an epic's brief folder", () => {
      const under = (containerPath: string) =>
        launch({ mounts: [{ hostPath: '/data/runs/EPIC-1/other', containerPath, readonly: true }] });
      for (const path of [
        '/work/brief/epics/EPIC-1',
        '/work/brief/epics/EPIC-1/other',
        '/work/brief/epics/EPIC-1/images/sub',
        '/work/brief/epics/../images',
        '/work/brief/epics/bad key/images',
      ]) {
        expect(() => sandboxArgs(under(path), home)).toThrow('sandbox mount is not allowed');
      }
    });

    it('refuses a symlink that leaves the allowed roots', () => {
      const base = realpathSync(mkdtempSync(join(tmpdir(), 'swarmloop-link-')));
      mkdirSync(join(base, 'repo'));
      mkdirSync(join(base, 'secret'));
      symlinkSync(join(base, 'secret'), join(base, 'repo', 'escape'));
      const mount = (hostPath: string) =>
        launch({ workRoots: [join(base, 'repo')], mounts: [{ hostPath, containerPath: '/work' }] });
      expect(() => sandboxArgs(mount(join(base, 'repo')), home)).not.toThrow();
      expect(() => sandboxArgs(mount(join(base, 'repo', 'escape')), home)).toThrow('sandbox mount is not allowed');
    });

    it('has two sandboxArgs callers and both pass workRoots', () => {
      const files = readdirSync(join(__dirname, '..', '..'), { recursive: true, encoding: 'utf8' })
        .filter((file) => file.endsWith('.ts') && !file.endsWith('.spec.ts'))
        .map((file) => join(__dirname, '..', '..', file));
      const callers = files.filter(
        (file) => /\bsandboxArgs\(/.test(readFileSync(file, 'utf8')) && !file.endsWith('/launch/launch.ts'),
      );
      expect(callers.map((file) => basename(file)).sort()).toEqual(['sandbox.service.ts']);
      for (const file of callers) {
        expect(readFileSync(file, 'utf8')).toContain('workRoots');
      }
    });
  });

  it('gives the release downloads of native packages to the setup only', () => {
    expect(setupHosts()).toEqual(expect.arrayContaining(['github.com', 'release-assets.githubusercontent.com']));
    expect(packageRegistries()).not.toContain('github.com');
    expect(() => sandboxArgs(launch({ allowHosts: setupHosts() }), home)).not.toThrow();
  });

  it('rejects a production host, the home directory, and root', () => {
    expect(() => sandboxArgs(launch({ allowHosts: ['api.example.com'] }), home)).toThrow(
      'api.example.com is a production host',
    );
    expect(() => sandboxArgs(launch({ mounts: [{ hostPath: home, containerPath: '/work' }] }), home)).toThrow(
      SwarmloopError,
    );
    expect(() => sandboxArgs(launch({ userId: 0 }), home)).toThrow('sandbox user is root');
    expect(sandboxUserId(502)).toBe(502);
    expect(sandboxUserId(0, '502')).toBe(502);
    expect(sandboxUserId(0, '')).toBe(1000);
    expect(sandboxUserId(0, 'abc')).toBe(1000);
    expect(sandboxUserId(0, '0')).toBe(1000);
  });

  it('passes only the model key and allows that provider', () => {
    const args = sandboxArgs(
      launch({
        allowHosts: ['api2.cursor.sh'],
        env: [{ name: 'CURSOR_API_KEY', value: 'cursor-test-key' }],
      }),
      home,
    );
    expect(args.filter((arg) => arg === '--env')).toEqual(['--env']);
    expect(args[args.indexOf('--env') + 1]).toBe('CURSOR_API_KEY=cursor-test-key');
    expect(args[args.indexOf('--network') + 1]).toBe('swarmloop-registry');
    expect(() => sandboxArgs(launch({ env: [{ name: 'GITLAB_TOKEN', value: 'x' }] }), home)).toThrow(
      'sandbox env is not allowed',
    );
    const both = { name: 'CLAUDE_CODE_OAUTH_TOKEN', value: 'token' };
    const claude = sandboxArgs(launch({ env: [both] }), home);
    expect(claude.filter((arg) => arg === '--env')).toEqual(['--env']);
    expect(claude[claude.indexOf('--env') + 1]).toBe('CLAUDE_CODE_OAUTH_TOKEN=token');
    expect(claude.join(' ')).not.toContain('ANTHROPIC_API_KEY');
  });

  it('uses an internal network only for local allowlist hosts', () => {
    const local = sandboxArgs(launch({ allowHosts: ['127.0.0.1:8080'] }), home);
    expect(local[local.indexOf('--network') + 1]).toBe('swarmloop-local');
    expect(local).toContain('host.docker.internal:host-gateway');
    const registry = sandboxArgs(launch({ allowHosts: ['registry.npmjs.org'] }), home);
    expect(registry[registry.indexOf('--network') + 1]).toBe('swarmloop-registry');
    expect(registry.join(' ')).not.toContain('--network host');
  });

  it('accepts the Packagist hosts as registries', () => {
    const args = sandboxArgs(launch({ allowHosts: ['repo.packagist.org', 'packagist.org'] }), home);
    expect(args[args.indexOf('--network') + 1]).toBe('swarmloop-registry');
  });

  it('names a missing docker daemon and a missing image', async () => {
    const sandbox = new SandboxService();
    sandbox.useDocker(async () => {
      throw new Error('down');
    });
    await expect(sandbox.assertReady('cursor')).rejects.toMatchObject({
      code: ERROR_CODES.DOCKER_UNAVAILABLE,
      message: 'docker is not running',
    });
    sandbox.useDocker(async (args) => {
      if (args[0] === 'info') {
        return 'ok';
      }
      throw new Error('missing');
    });
    await expect(sandbox.assertReady('claude')).rejects.toMatchObject({
      code: ERROR_CODES.IMAGE_MISSING,
      message: expect.stringContaining(`image ${imageName('agent-claude')} is missing`),
    });
  });

  it('tells whether docker answers, running only info', async () => {
    const sandbox = new SandboxService();
    const calls: string[][] = [];
    sandbox.useDocker(async (args) => {
      calls.push(args);
      return 'ok';
    });
    await expect(sandbox.dockerAnswers()).resolves.toBe(true);
    sandbox.useDocker(async (args) => {
      calls.push(args);
      throw new Error('down');
    });
    await expect(sandbox.dockerAnswers()).resolves.toBe(false);
    expect(calls).toEqual([['info'], ['info']]);
  });

  it('reads the sandbox container cpu and memory', async () => {
    expect(parseDockerStats('12.50% 80.5MiB / 7.653GiB\n')).toEqual({
      cpuPercent: 12.5,
      rssBytes: Math.round(80.5 * 1024 * 1024),
    });
    const sandbox = new SandboxService();
    sandbox.useDocker(async (args) => {
      expect(args).toEqual(['stats', '--no-stream', '--format', '{{.Name}} {{.CPUPerc}} {{.MemUsage}}']);
      return 'swarmloop-plan 3.25% 2KiB / 64MiB\n';
    });
    await expect(sandbox.stats('swarmloop-plan')).resolves.toEqual({ cpuPercent: 3.25, rssBytes: 2 * 1024 });
  });
});
