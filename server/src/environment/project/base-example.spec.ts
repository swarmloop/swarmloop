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

  it('has one public address with pages at /, the API and a live channel under /api, and no address in an image', () => {
    const address = entry('- The project has one public address');

    expect(address).toContain(
      'its pages are at `/`, its API under `/api`, and a live channel under `/api` too (for example `/api/socket.io`)',
    );
    expect(address).toContain(
      'The API itself answers under `/api` in every way it is started, so nothing on the way changes a path.',
    );
    expect(address).toContain(
      'A page calls the address it was opened at, so no image holds an address and no setting names one for the pages.',
    );
    expect(address).toContain(
      'The public address is a setting, read when the project starts with a local default, only where something outside a page needs it: a link in a mail, the return address of a sign-in, a phone app.',
    );
    expect(address).toContain('These apply to the parts the project has.');
  });

  it('gives docker compose up as the first way to run the project in the README', () => {
    expect(entry('- `README.md`')).toContain('with `docker compose up` as the first way to run it');
  });

  it('has the compose file of the repository with the pages start all repositories of a product', () => {
    expect(entry('- When one product is several repositories')).toContain(
      'the compose file of the repository with the pages starts all of them, so one clone is enough',
    );
  });

  it('has one entry service for more than one public part, its one port, its routes in a file and no Docker socket', () => {
    const traefik = entry('- When the project has more than one public part');

    expect(traefik).toContain(
      'one entry service, Traefik, always runs and is the only one that publishes a port, and that port is one setting',
    );
    expect(traefik).toContain('It sends `/api` to the API and the rest to the pages, WebSockets included.');
    expect(traefik).toContain('reads its routes from a file of the repository, so it never gets the Docker socket');
    expect(traefik).toContain('A project with one public part publishes its own port and has no entry service.');
  });

  it('has the profile domain off by default, with HTTPS for one name, a volume, HTTP to HTTPS and both ways in the README', () => {
    const domain = entry('- The profile `domain`');

    expect(domain).toContain(
      'is off by default and is started with `docker compose --profile domain up` and the one setting `DOMAIN`',
    );
    expect(domain).toContain('adds HTTPS for that one name in front of the same entry');
    expect(domain).toContain(
      "gets and renews the certificate from Let's Encrypt, keeps it in a volume and sends HTTP to HTTPS",
    );
    expect(domain).toContain('publishes the HTTP and HTTPS ports');
    expect(domain).toContain('With `DOMAIN` set, the public address follows from it');
    expect(domain).toContain(
      'Traefik also reads its routes from a file of the repository, so it never gets the Docker socket',
    );
    expect(domain).toContain('Without the profile the project answers plain HTTP');
    expect(domain).toContain('a tunnel or a proxy that already ended HTTPS');
    expect(domain).toContain("The project's `README.md` names both ways.");
  });

  it('has one CI job that opens two host names, then the domain profile with a self-signed certificate, in CI only', () => {
    const job = entry('- When the project ships a service or pages, one CI job');

    expect(job).toContain('starts the compose file and opens the project at two host names');
    expect(job).toContain('with no new build and no changed setting');
    expect(job).toContain(
      'a page answers, the API answers under `/api`, and a live channel connects when there is one',
    );
    expect(job).toContain(
      'Then it starts the profile `domain` once (`--profile domain`) with a test domain and a self-signed certificate and checks the same',
    );
    expect(job).toContain('Each check applies to the parts the project has.');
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
