import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { commitFiles, makeRepo, runGit } from '../../../git/repo.spec-helpers';
import type { DockerRunner } from '../../../sandbox/sandbox.service';
import { serviceImage } from './images';
import { type ComposeProject, planServices } from './plan';

/** The value of a flag: the argument after it. */
function valueAfter(args: string[], flag: string): string {
  return args[args.indexOf(flag) + 1] ?? '';
}

/** The named contexts of a build, in the order docker gets them: each name with its value. */
function namedContexts(args: string[]): Record<string, string> {
  return Object.fromEntries(
    args.flatMap((arg, index): [string, string][] => {
      if (args[index - 1] !== '--build-context') {
        return [];
      }
      const at = arg.indexOf('=');
      return [[arg.slice(0, at), arg.slice(at + 1)]];
    }),
  );
}

/** A fake docker that reads what a build reads while docker would: the Dockerfile and the folders of its named contexts. */
function fakeDocker() {
  const builds: {
    args: string[];
    dockerfile: string;
    contexts: Record<string, string>;
    legacyApp: string;
    shared: string[];
  }[] = [];
  const docker: DockerRunner = (args) => {
    if (args[0] === 'image') {
      return Promise.reject(new Error('no such image'));
    }
    if (args[0] === 'buildx') {
      const contexts = namedContexts(args);
      builds.push({
        args,
        dockerfile: readFileSync(valueAfter(args, '-f'), 'utf8'),
        contexts,
        legacyApp: readFileSync(join(contexts.legacy ?? '', 'app.txt'), 'utf8'),
        shared: readdirSync(contexts.shared ?? ''),
      });
    }
    return Promise.resolve('');
  };
  return { docker, builds };
}

describe('a compose build of the holding repository, with a use repository, built for real', () => {
  it('builds with buildx: the arguments, target, platform and named contexts, the use folder at its pinned commit, and the Dockerfile of the holding repository', async () => {
    const holding = makeRepo({
      'docker/app/Dockerfile': 'FROM scratch\n',
      'docker/app/conf.txt': 'conf\n',
      'lib/x.txt': 'x\n',
    });
    const holdingCommit = runGit(holding, ['rev-parse', 'HEAD']).trim();
    const legacy = makeRepo({ Dockerfile: 'FROM legacy\n', 'app.txt': 'legacy v1\n' });
    const legacyCommit = runGit(legacy, ['rev-parse', 'HEAD']).trim();
    commitFiles(legacy, { 'app.txt': 'legacy v2\n' });
    const address = `https://example.com/lib.git#${'e'.repeat(40)}`;
    const project: ComposeProject = {
      services: {
        app: {
          build: {
            context: '/work/docker/app',
            dockerfile: 'Dockerfile',
            args: { VERSION: '1' },
            target: 'prod',
            additional_contexts: { shared: '/work/lib', lib: address, legacy: '/legacy' },
          },
          platform: 'linux/amd64',
        },
      },
    };
    const plan = planServices(project, { app: { repository: 'legacy', commit: legacyCommit } })[0];
    if (plan === undefined) {
      throw new Error('no plan');
    }
    const fake = fakeDocker();

    const image = await serviceImage(
      {
        docker: fake.docker,
        keep: (_what, text) => Promise.resolve(text),
        pathOf: (name) => Promise.resolve(name === 'legacy' ? legacy : null),
        repositories: () => Promise.resolve(['legacy']),
      },
      plan,
      { path: holding, commit: holdingCommit },
      'docker-compose.yml',
    );

    expect(image).toMatch(/^swarmloop-env-[^:]+-app:[0-9a-f]{12}$/);
    const [build] = fake.builds;
    expect(build?.args.slice(0, 4)).toEqual(['buildx', 'build', '--load', '--progress=plain']);
    expect(build?.args).toEqual(
      expect.arrayContaining(['--build-arg', 'VERSION=1', '--target', 'prod', '--platform', 'linux/amd64']),
    );
    expect(Object.keys(build?.contexts ?? {})).toEqual(['legacy', 'lib', 'shared']);
    expect(build?.contexts.lib).toBe(address);
    expect(build?.legacyApp).toBe('legacy v1\n');
    expect(build?.shared).toEqual(['x.txt']);
    expect(build?.dockerfile).toBe('FROM scratch\n');
  });
});
