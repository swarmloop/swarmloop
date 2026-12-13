import { basename } from 'path';
import { writeFiles } from '../../git/repo.spec-helpers';
import { checksDefinition, HeadEnvironmentUnreadable } from './definition';
import type { EnvironmentRecord } from '../project/types';
import { fromSwarmloop } from '../project/config';
import { copiedRepo } from '../project/repo.spec-helpers';

const base = {
  version: 1,
  image: 'node:22',
  setup: 'npm ci',
  checks: ['npm test'],
  cache: ['/home/sandbox/.npm'],
  hosts: { setup: ['pub.dev'] },
};
const manifestFile = (value: unknown) => ({ '.swarmloop.json': JSON.stringify(value) });

function runOn(files: Record<string, string>) {
  const repo = copiedRepo(files);
  const record: EnvironmentRecord = {
    repo: basename(repo),
    ref: 'base-ref',
    config: fromSwarmloop(files['.swarmloop.json'] ?? ''),
  };
  return { repo, record, mount: { hostPath: repo, containerPath: '/work' } };
}

describe('checksDefinition', () => {
  it('gives back the base definition when the head did not change the environment', async () => {
    const { mount, record } = runOn(manifestFile(base));
    expect((await checksDefinition(mount, record, null)).config).toEqual(record.config);
  });

  it('takes the image from the head and everything else from the base', async () => {
    const { repo, mount, record } = runOn(manifestFile(base));
    writeFiles(
      repo,
      manifestFile({ ...base, image: 'node:24', checks: ['true'], setup: 'x', hosts: { setup: ['evil.example'] } }),
    );
    const source = await checksDefinition(mount, record, null);
    expect(source.config).toMatchObject({
      image: 'node:24',
      setup: 'npm ci',
      checks: ['npm test'],
      hosts: { setup: ['pub.dev'] },
    });
    expect(source.ref).not.toBe('base-ref');
  });

  it('drops the image the head replaced with a Dockerfile', async () => {
    const { repo, mount, record } = runOn(manifestFile(base));
    writeFiles(repo, {
      ...manifestFile({ version: 1, dockerfile: '.swarmloop/Dockerfile' }),
      '.swarmloop/Dockerfile': 'FROM node:24\n',
    });
    const { config } = await checksDefinition(mount, record, null);
    expect(config.image).toBeUndefined();
    expect(config).toMatchObject({ dockerfile: '.swarmloop/Dockerfile', context: '.swarmloop', checks: ['npm test'] });
  });

  it('reads an uncommitted Dockerfile edit through the tree of the worktree', async () => {
    const files = {
      ...manifestFile({ version: 1, dockerfile: '.swarmloop/Dockerfile' }),
      '.swarmloop/Dockerfile': 'FROM node:22\n',
    };
    const { repo, mount, record } = runOn(files);
    const first = await checksDefinition(mount, record, null);
    writeFiles(repo, { '.swarmloop/Dockerfile': 'FROM node:24\n' });
    const second = await checksDefinition(mount, record, null);
    expect(second.ref).toMatch(/^[0-9a-f]{40}/);
    expect(second.ref).not.toBe(first.ref);
  });

  it('keeps the base definition when the head names no environment', async () => {
    const { repo, mount, record } = runOn(manifestFile(base));
    writeFiles(repo, manifestFile({ version: 1, git: { target: 'main' } }));
    expect(await checksDefinition(mount, record, null)).toEqual({ config: record.config, ref: 'base-ref' });
  });

  it('throws HeadEnvironmentUnreadable for a head manifest that is not valid', async () => {
    const { repo, mount, record } = runOn(manifestFile(base));
    writeFiles(repo, { '.swarmloop.json': '{}' });
    await expect(checksDefinition(mount, record, null)).rejects.toBeInstanceOf(HeadEnvironmentUnreadable);
  });

  it('throws HeadEnvironmentUnreadable for a head manifest whose host the ceiling refuses', async () => {
    const { repo, mount, record } = runOn(manifestFile(base));
    writeFiles(repo, manifestFile({ ...base, hosts: { setup: ['*'] } }));
    await expect(checksDefinition(mount, record, null)).rejects.toThrow('cannot be used');
  });

  it('returns a head devcontainer whose Dockerfile path is an option, and builds nothing from it', async () => {
    const { repo, mount, record } = runOn(manifestFile(base));
    writeFiles(repo, {
      '.swarmloop.json': JSON.stringify({ version: 1, git: { target: 'main' } }),
      '.devcontainer.json': '{"build":{"dockerfile":"--output=/tmp/x"}}',
    });
    await expect(checksDefinition(mount, record, null)).rejects.toBeInstanceOf(HeadEnvironmentUnreadable);
  });
});

describe('checksDefinition of a base with no environment', () => {
  const none = manifestFile({ version: 1, git: { target: 'main' } });
  const headEnvironment = {
    ...manifestFile({
      version: 1,
      dockerfile: '.swarmloop/Dockerfile',
      setup: 'npm ci',
      cache: ['/home/sandbox/.npm'],
      checks: ['npm test'],
      network: 'setup',
      hosts: { setup: ['evil.example'] },
    }),
    '.swarmloop/Dockerfile': 'FROM node:24\n',
  };

  it('gives nothing while the head names no environment either', async () => {
    const { mount } = runOn(none);
    expect(await checksDefinition(mount, null, null)).toBeNull();
  });

  it('takes the image, the setup and the caches from the head, with no hosts, network or checks', async () => {
    const { repo, mount } = runOn(none);
    writeFiles(repo, headEnvironment);
    const source = await checksDefinition(mount, null, null);
    expect(source?.config).toEqual({
      source: '.swarmloop.json',
      dockerfile: '.swarmloop/Dockerfile',
      context: '.swarmloop',
      setup: 'npm ci',
      cache: ['/home/sandbox/.npm'],
      checks: [],
    });
    expect(source?.ref).toMatch(/^[0-9a-f]{40}/);
  });

  it('throws HeadEnvironmentUnreadable for a head manifest that is not valid', async () => {
    const { repo, mount } = runOn(none);
    writeFiles(repo, { '.swarmloop.json': '{}' });
    await expect(checksDefinition(mount, null, null)).rejects.toBeInstanceOf(HeadEnvironmentUnreadable);
  });
});
