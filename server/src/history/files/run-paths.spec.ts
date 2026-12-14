import { join } from 'path';
import { AppConfig } from '../../config/env/env';
import { testEnv } from '../../config/env/env.spec-helpers';
import { attachmentsDir, imagesDir } from './run-paths';

const config = new AppConfig(testEnv({ SWARMLOOP_ROOT: '/srv/swarm' }));

describe('imagesDir', () => {
  it('sits in the run state folder next to the attachments', () => {
    expect(imagesDir(config, 'run-1')).toBe(join('/srv/swarm', 'data', 'runs', 'run-1', 'agent-state', 'images'));
    expect(attachmentsDir(config, 'run-1')).toBe(
      join('/srv/swarm', 'data', 'runs', 'run-1', 'agent-state', 'attachments'),
    );
  });

  it.each(['../x', 'a/b', '..'])('refuses the key %j', (key) => {
    expect(() => imagesDir(config, key)).toThrow('invalid');
    expect(() => attachmentsDir(config, key)).toThrow('invalid');
  });
});
