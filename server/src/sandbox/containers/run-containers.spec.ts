import { AppConfig } from '../../config/env/env';
import { testEnv } from '../../config/env/env.spec-helpers';
import { SandboxService } from '../sandbox.service';
import { killAttempt } from './run-containers';

describe('removing a container takes its unnamed volumes', () => {
  it('killAttempt removes each container of the attempt with -v', async () => {
    const calls: string[][] = [];
    const docker = (args: string[]) => {
      calls.push(args);
      return Promise.resolve(args[1] === '-aq' ? 'abc123\n' : '');
    };
    expect(await killAttempt(docker, 'attempt-1')).toBe(true);
    expect(calls).toContainEqual(['rm', '-f', '-v', 'abc123']);
  });

  it('SandboxService.remove removes the named container with -v', async () => {
    const sandbox = new SandboxService(new AppConfig(testEnv()));
    const calls: string[][] = [];
    sandbox.useDocker((args) => {
      calls.push(args);
      return Promise.resolve('');
    });
    await sandbox.remove('swarmloop-run-k-implement');
    expect(calls).toEqual([['rm', '-f', '-v', 'swarmloop-run-k-implement']]);
  });
});
