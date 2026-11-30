import { readFileSync } from 'fs';
import { join } from 'path';
import type { SandboxMount } from '../../../core/files/sandbox-mount';
import type { EnvironmentConfig } from '../../../environment/image/manifest-types';
import { fromSwarmloop, SWARMLOOP_FILE } from '../../../environment/project/config';

/** The environment of the first mount's manifest when it names screens; none for a project without screens or with an unreadable manifest. */
export function screensEnvironment(mounts: SandboxMount[]): EnvironmentConfig | undefined {
  const mount = mounts[0];
  if (!mount) return undefined;
  try {
    const environment = fromSwarmloop(readFileSync(join(mount.hostPath, SWARMLOOP_FILE), 'utf8'));
    return environment.screens ? environment : undefined;
  } catch {
    return undefined;
  }
}
