import { RUNTIME_NAMES, runtimeFor } from '../../integrations/agent-runtime/agent-runtime.registry';
import { assertProject } from './checks';
import type { ProjectLaunch } from './types';

const HOME = '/home/swarmloop';
const project: ProjectLaunch = {
  image: 'node:22',
  cliVolume: 'swarmloop-cli-claude-0123456789ab',
  path: '/usr/local/bin:/usr/bin',
  certFile: false,
  caches: [],
};

describe('assertProject', () => {
  it.each(RUNTIME_NAMES)('accepts the command of the %s adapter', (name) => {
    expect(() => assertProject(project, [runtimeFor(name).command], HOME)).not.toThrow();
  });

  it('refuses a command that no adapter runs, and no command', () => {
    expect(() => assertProject(project, ['sh'], HOME)).toThrow('sandbox project image is not allowed');
    expect(() => assertProject(project, [], HOME)).toThrow('sandbox project image is not allowed');
  });

  it('accepts a setup launch with a shell and no command, and refuses one with a command', () => {
    const setup = { ...project, shell: 'npm ci' };
    expect(() => assertProject(setup, [], HOME)).not.toThrow();
    expect(() => assertProject(setup, ['claude'], HOME)).toThrow('sandbox project image is not allowed');
  });
});
