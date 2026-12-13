import { mkdirSync, mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { git } from '../../../testing/git-fixture';
import { pipelineRefRepos } from './ref-repos';

function repo(root: string, name: string, origin: string): { hostPath: string; containerPath: string; mode: 'rw' } {
  const hostPath = join(root, name);
  mkdirSync(hostPath);
  git(hostPath, ['init', '-q']);
  git(hostPath, ['remote', 'add', 'origin', origin]);
  return { hostPath, containerPath: `/work/${name}`, mode: 'rw' };
}

/** The origins the checkouts store: the same as each folder's git origin, unless a test changes it. */
function storedOf(origins: Record<string, string>) {
  return { originOf: async (name: string) => origins[name] ?? null };
}

describe('pipelineRefRepos', () => {
  const stored = storedOf({
    'billing-api': 'https://gitlab.example/group/billing-api.git',
    'billing-web': 'https://gitlab.example/group/billing-web.git',
  });

  it('reads the project of a tree from the stored origin when the folder git origin differs', async () => {
    const root = mkdtempSync(join(tmpdir(), 'swarmloop-ref-repos-'));
    const mounts = [repo(root, 'billing-api', 'https://gitlab.example/group/moved.git')];
    const ref = 'project: group/billing-api\nref: feature/x\nsha: abc\n';
    expect(await pipelineRefRepos(ref, mounts, stored)).toEqual(['billing-api']);
  });

  it('names the repos whose project the pipeline reference holds', async () => {
    const root = mkdtempSync(join(tmpdir(), 'swarmloop-ref-repos-'));
    const mounts = [
      repo(root, 'billing-api', 'https://gitlab.example/group/billing-api.git'),
      repo(root, 'billing-web', 'https://gitlab.example/group/billing-web.git'),
    ];
    const ref = 'project: group/billing-api\nref: feature/x\nsha: abc\n';
    expect(await pipelineRefRepos(ref, mounts, stored)).toEqual(['billing-api']);
  });

  it('names nothing without a pipeline reference', async () => {
    const root = mkdtempSync(join(tmpdir(), 'swarmloop-ref-repos-'));
    const mounts = [repo(root, 'billing-api', 'https://gitlab.example/group/billing-api.git')];
    expect(await pipelineRefRepos(null, mounts, stored)).toEqual([]);
  });
});
