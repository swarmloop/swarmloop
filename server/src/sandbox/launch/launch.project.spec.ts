import { SwarmloopError } from '../../core/errors/swarmloop-error';
import type { SandboxMount } from '../../core/files/sandbox-mount';
import { imageName } from '../images/image-resolver';
import { home, launch } from './launch.spec-helpers';
import { KEEP_PATH, sandboxArgs } from './launch';
import type { SandboxLaunch } from './types';

describe('sandbox launch', () => {
  describe('in the project image', () => {
    const project = {
      image: 'swarmloop-env-demo:0123456789ab',
      cliVolume: 'swarmloop-cli-claude-0123456789ab',
      path: '/usr/local/bin:/usr/bin:/bin',
      certFile: true,
      caches: [
        {
          hostPath: '/app/data/env-cache/demo/npm',
          daemonPath: '/Users/dev/swarmloop/data/env-cache/demo/npm',
          containerPath: '/home/sandbox/.npm',
          readonly: false,
        },
      ],
    };
    const command = ['claude', '--print', 'hello'];

    it('mounts portable Git metadata read-only and trusts only its repository path', () => {
      const metadata = { hostPath: '/tmp/git-copy', containerPath: '/work/demo/.git', readonly: true };
      const given = launch({ runtime: 'claude', command, project });
      given.mounts.push(metadata);
      const text = sandboxArgs(given, home).join(' ');
      expect(text).toContain('dst=/work/demo/.git,readonly=true');
      expect(text).toContain('GIT_CONFIG_VALUE_0=/work/demo');
      expect(text).toContain('GIT_OPTIONAL_LOCKS=0');
      metadata.readonly = false;
      expect(() => sandboxArgs(given, home)).toThrow('git metadata must be read-only');
    });

    describe("mounts a checkout's object store inside the Git metadata", () => {
      const objects = (containerPath: string, patch: Partial<SandboxMount> = {}): SandboxMount => ({
        hostPath: '/tmp/worktrees/demo/.git/objects',
        containerPath,
        readonly: true,
        ...patch,
      });
      const withMount = (mount: SandboxMount): SandboxLaunch => {
        const given = launch({ runtime: 'claude', command, project });
        given.mounts.push(mount);
        return given;
      };

      it('read-only, as a bind, for a linked worktree and for a .git directory', () => {
        for (const path of ['/swarmloop-git/git-ab12/objects', '/work/demo/.git/objects', '/work/.git/objects']) {
          const text = sandboxArgs(withMount(objects(path)), home).join(' ');
          expect(text).toContain(`type=bind,src=/tmp/worktrees/demo/.git/objects,dst=${path},readonly=true`);
        }
      });

      it('read-only, from the checkouts volume with its subpath', () => {
        const mount = objects('/swarmloop-git/git-ab12/objects', {
          volume: 'swarmloop-checkouts',
          volumeSubpath: 'demo/.git/objects',
        });
        expect(sandboxArgs(withMount(mount), home).join(' ')).toContain(
          'type=volume,src=swarmloop-checkouts,volume-subpath=demo/.git/objects,dst=/swarmloop-git/git-ab12/objects,readonly=true',
        );
      });

      it('never writable, never from outside the work roots, and no other path under a git dir', () => {
        expect(() => sandboxArgs(withMount(objects('/work/demo/.git/objects', { readonly: false })), home)).toThrow(
          'git metadata must be read-only',
        );
        expect(() =>
          sandboxArgs(withMount(objects('/work/demo/.git/objects', { hostPath: '/etc/demo/objects' })), home),
        ).toThrow('sandbox mount is not allowed');
        expect(() => sandboxArgs(withMount(objects('/work/demo/.git/hooks')), home)).toThrow(
          'sandbox mount is not allowed',
        );
      });

      it('trusts only the repositories, not their object stores', () => {
        const text = sandboxArgs(withMount(objects('/work/demo/.git/objects')), home).join(' ');
        expect(text).not.toContain('GIT_CONFIG_COUNT');
      });
    });

    it('runs the CLI from the volume as the entrypoint of the project image', () => {
      const args = sandboxArgs(launch({ runtime: 'claude', command, project }), home);
      const text = args.join(' ');
      expect(text).toContain('type=volume,src=swarmloop-cli-claude-0123456789ab,dst=/opt/swarmloop,readonly=true');
      const image = args.indexOf('swarmloop-env-demo:0123456789ab');
      expect(args.slice(image - 2, image + 6)).toEqual([
        '--entrypoint',
        'sh',
        'swarmloop-env-demo:0123456789ab',
        '-c',
        KEEP_PATH,
        'sh',
        '/opt/swarmloop/bin/claude',
        '--print',
      ]);
      expect(text).not.toContain(imageName('agent-claude'));
      expect(text).toContain('PATH=/opt/swarmloop/bin:/usr/local/bin:/usr/bin:/bin');
      expect(text).toContain('HOME=/home/sandbox');
      expect(text).toContain('NODE_EXTRA_CA_CERTS=/opt/swarmloop/certs/ca-certificates.crt');
      expect(text).toContain('SSL_CERT_FILE=/opt/swarmloop/certs/ca-certificates.crt');
      expect(text).toContain('type=bind,src=/Users/dev/swarmloop/data/env-cache/demo/npm,dst=/home/sandbox/.npm');
    });

    it('gives tests an executable /tmp and keeps the same hardening', () => {
      const args = sandboxArgs(launch({ runtime: 'claude', command, project }), home);
      expect(args.join(' ')).toContain('type=bind,src=/tmp/worktrees/.tmp/PROJ-1/research,dst=/tmp,readonly=false');
      expect(args[args.indexOf('--pids-limit') + 1]).toBe('1024');
      expect(args).toEqual(expect.arrayContaining(['--cap-drop', 'ALL', 'no-new-privileges', '--read-only']));
      expect(args[args.indexOf('--user') + 1]).toBe('501:501');
    });

    it('mounts the run folder at /tmp from a volume or a host path, with no /tmp tmpfs', () => {
      const volume = sandboxArgs(
        launch({
          runtime: 'claude',
          command,
          project,
          tmp: {
            hostPath: '/tmp/worktrees/.tmp/PROJ-1/implement',
            volume: 'swarmloop-worktrees',
            volumeSubpath: '.tmp/PROJ-1/implement',
            containerPath: '/tmp',
          },
        }),
        home,
      );
      expect(volume.join(' ')).toContain(
        'type=volume,src=swarmloop-worktrees,volume-subpath=.tmp/PROJ-1/implement,dst=/tmp,readonly=false',
      );
      const host = sandboxArgs(launch({ runtime: 'claude', command, project }), home);
      for (const args of [volume, host]) {
        expect(args.filter((arg) => arg.startsWith('/tmp:'))).toEqual([]);
        expect(args[args.indexOf('--user') + 1]).toBe('501:501');
        expect(args).toEqual(expect.arrayContaining(['--cap-drop', 'ALL', 'no-new-privileges', '--read-only']));
      }
    });

    it.each([
      ['no /tmp mount', undefined, 'sandbox /tmp is missing'],
      ['a /tmp at another path', { hostPath: '/tmp/worktrees/.tmp/a', containerPath: '/var/tmp' }, 'not allowed'],
      [
        'a read-only /tmp',
        { hostPath: '/tmp/worktrees/.tmp/a', containerPath: '/tmp', readonly: true },
        'sandbox /tmp is not allowed',
      ],
      ['a /tmp outside the work roots', { hostPath: '/etc/shared', containerPath: '/tmp' }, 'not allowed'],
    ])('refuses a project launch with %s', (_name, tmp, message) => {
      expect(() => sandboxArgs({ ...launch({ runtime: 'claude', command, project }), tmp }, home)).toThrow(message);
    });

    it('mounts an environment cache from a bind or from a volume subpath', () => {
      const bind = sandboxArgs(launch({ runtime: 'claude', command, project }), home);
      expect(bind.join(' ')).toContain(
        'type=bind,src=/Users/dev/swarmloop/data/env-cache/demo/npm,dst=/home/sandbox/.npm,readonly=false',
      );
      const cache = {
        hostPath: '/app/data/env-cache/demo/npm',
        volume: 'swarmloop-data',
        volumeSubpath: 'env-cache/demo/npm',
        containerPath: '/home/sandbox/.npm',
        readonly: false,
      };
      const volume = sandboxArgs(
        launch({ runtime: 'claude', command, project: { ...project, caches: [cache] } }),
        home,
      );
      expect(volume.join(' ')).toContain(
        'type=volume,src=swarmloop-data,volume-subpath=env-cache/demo/npm,dst=/home/sandbox/.npm,readonly=false',
      );
    });

    it('leaves the image CA bundle alone when it has one', () => {
      const args = sandboxArgs(launch({ runtime: 'claude', command, project: { ...project, certFile: false } }), home);
      expect(args.join(' ')).not.toContain('SSL_CERT_FILE');
      expect(args.join(' ')).toContain('NODE_EXTRA_CA_CERTS');
    });

    it.each([
      ['a strange image', { image: 'x; rm -rf /' }],
      ['a foreign volume', { cliVolume: 'my-volume' }],
      [
        'a cache outside the home',
        { caches: [{ hostPath: '/Users/dev/c', daemonPath: '/Users/dev/c', containerPath: '/etc/x' }] },
      ],
      [
        'a cache from the ssh folder',
        {
          caches: [{ hostPath: '/Users/dev/.ssh', daemonPath: '/Users/dev/.ssh', containerPath: '/home/sandbox/.npm' }],
        },
      ],
    ])('refuses %s', (_name, patch) => {
      expect(() =>
        sandboxArgs(launch({ runtime: 'claude', command, project: { ...project, ...patch } }), home),
      ).toThrow(SwarmloopError);
    });

    it('runs a setup command with sh and no agent command', () => {
      const args = sandboxArgs(
        launch({ runtime: 'claude', command: [], project: { ...project, shell: 'npm ci' } }),
        home,
      );
      expect(args.slice(-5)).toEqual(['--entrypoint', 'sh', 'swarmloop-env-demo:0123456789ab', '-c', 'npm ci']);
      expect(() =>
        sandboxArgs(launch({ runtime: 'claude', command, project: { ...project, shell: 'npm ci' } }), home),
      ).toThrow(SwarmloopError);
    });

    it('refuses a command that is not an agent CLI', () => {
      expect(() => sandboxArgs(launch({ command: ['sh', '-c', 'x'], project }), home)).toThrow(SwarmloopError);
    });

    describe('on a check network', () => {
      const shell = { ...project, shell: 'npm run serve' };
      const network = 'swarmloop-check-PROJ-1-3';
      const onNetwork = (patch: Partial<SandboxLaunch> = {}) =>
        launch({ runtime: 'claude', command: [], project: shell, network, ...patch });

      it('joins the network the launch names instead of none', () => {
        const args = sandboxArgs(onNetwork(), home);
        expect(args[args.indexOf('--network') + 1]).toBe(network);
        expect(args).not.toContain('none');
      });

      it('keeps no network for a project launch that names none', () => {
        const args = sandboxArgs(launch({ runtime: 'claude', command: [], project: shell }), home);
        expect(args[args.indexOf('--network') + 1]).toBe('none');
      });

      it.each([
        ['a name that is not a check network', { network: 'bridge' }],
        ['a name that is another network', { network: 'swarmloop-sandbox' }],
        ['allow hosts', { allowHosts: ['registry.npmjs.org'] }],
        ['an egress address', { egress: { ip: '198.18.4.4' } }],
        ['no project', { project: undefined, command: ['claude'] }],
      ])('refuses %s', (_name, patch) => {
        expect(() => sandboxArgs(onNetwork(patch), home)).toThrow('sandbox network is not allowed');
      });
    });

    it('keeps the agent image and the small /tmp without a project', () => {
      const args = sandboxArgs(launch(), home);
      expect(args).toContain(imageName('agent-cursor'));
      expect(args).toContain('/tmp:rw,nosuid,nodev,size=64m,mode=1777');
      expect(args.join(' ')).not.toContain('/opt/swarmloop');
    });
  });
});
