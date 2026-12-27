import { readFileSync } from 'fs';
import { join } from 'path';
import { fromSwarmloop } from './config';

const text = readFileSync(join(__dirname, '../../../../skills/implement/project-base.md'), 'utf8');

describe('the project base example', () => {
  it('is a valid .swarmloop.json with at least one check', () => {
    const block = /```json\n([\s\S]*?)\n```/.exec(text)?.[1] ?? '';

    expect(() => fromSwarmloop(block)).not.toThrow();
    expect(fromSwarmloop(block).checks.length).toBeGreaterThan(0);
  });

  it('takes ARCHITECTURE.md from its map task instead of writing it', () => {
    const files = text.slice(text.indexOf('## (a) Files'), text.indexOf('## (b) Checks'));
    const entry = files.split('\n').find((line) => line.startsWith('- `ARCHITECTURE.md`'));

    expect(entry).toContain('is not written by the base');
    expect(entry).toContain('takes its map from the map task before the base');
    expect(entry).not.toContain('Proving the work');
  });

  it('carries an architecture section with an entry for each rule that always applies', () => {
    const block = /```json\n([\s\S]*?)\n```/.exec(text)?.[1] ?? '';
    const section = fromSwarmloop(block).architecture;

    expect(section?.version).toBe(1);
    expect(section?.has).toEqual([]);
    expect(Object.keys(section?.rules ?? {}).sort()).toEqual(
      ['boundaries', 'dangerous-uses', 'errors-and-traces', 'modules', 'shared-once', 'supply-chain'].sort(),
    );
  });
});

describe('the project base and a project that starts with docker compose up', () => {
  const files = text.slice(text.indexOf('## (a) Files'), text.indexOf('## (b) Checks'));
  const entry = (start: string) => files.split('\n').find((line) => line.startsWith(start)) ?? '';

  it('says once that each point is a default the requirements replace, and writes a license only when named', () => {
    const sentence =
      'Every point of this base is a default, and what the requirements say about a point takes its place, for example another way to run or host the project, or no containers at all.';

    expect(text.split(sentence)).toHaveLength(2);
    expect(text).toContain('A license file is written only when the requirements name a license.');
  });

  it('gives a service or pages an image that runs in production mode, not as root, as a compose service', () => {
    const image = entry('- When the project ships a service or pages, an image');

    expect(image).toContain('runs it in production mode and not as root');
    expect(image).toContain("one more service of the repository's own compose file");
    expect(image).toContain('the base writes that file when the repository has none');
    expect(image).toContain('with a health check and a volume for what it keeps');
    expect(image).toContain('Every variable of the compose file has a default, except a secret');
    expect(image).toContain('makes at its first start and keeps in a volume, never a known default');
  });

  it('reads each public address when the project starts, with a local default, never at build', () => {
    const address = entry('- Every public address of the project');

    expect(address).toContain('is a setting read when it starts, with a local default');
    expect(address).toContain('never written in when the image is built');
  });

  it('gives docker compose up as the first way to run the project in the README', () => {
    expect(entry('- `README.md`')).toContain('with `docker compose up` as the first way to run it');
  });

  it('has the compose file of the repository with the pages start all repositories of a product', () => {
    expect(entry('- When one product is several repositories')).toContain(
      'the compose file of the repository with the pages starts all of them, so one clone is enough',
    );
  });

  it('has a Traefik service off by default, under a domain, over HTTPS, with its routes in a file and no Docker socket', () => {
    const traefik = entry('- A Traefik service');

    expect(traefik).toContain('off by default under the profile `domain`');
    expect(traefik).toContain('`docker compose --profile domain up` and one setting, `DOMAIN`');
    expect(traefik).toContain('at its own address under `DOMAIN` over HTTPS, WebSockets included');
    expect(traefik).toContain("gets and renews the certificates from Let's Encrypt, keeps them in a volume");
    expect(traefik).toContain('sends HTTP to HTTPS');
    expect(traefik).toContain('With `DOMAIN` set, the public addresses follow from it');
    expect(traefik).toContain('reads its routes from a file of the repository, so it never gets the Docker socket');
  });

  it('has one CI job that starts the compose file and then the domain profile with a self-signed certificate, in CI only', () => {
    const job = entry('- When the project ships a service or pages, one CI job');

    expect(job).toContain('starts the compose file and checks that the project answers');
    expect(job).toContain('`--profile domain`, a test domain and a self-signed certificate and checks each route');
    expect(job).toContain('It runs in CI only: `services.use` does not name the project');
    expect(job).toContain('no check of a run builds or starts it');
  });

  it('has the planner put the base of the pages repository after the other repositories have their images', () => {
    const core = readFileSync(join(__dirname, '../../../../skills/plan/planner-core.md'), 'utf8');
    const environment = core.slice(core.indexOf("## A repository's environment"));
    const section = environment.slice(0, environment.indexOf('\n## ', 4));

    expect(section).toContain(
      'When one product is several repositories, the base of the repository with the pages comes after the other repositories have their images, because its compose file starts all of them.',
    );
  });
});
