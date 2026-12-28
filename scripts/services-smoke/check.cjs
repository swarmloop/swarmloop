'use strict';
// The services check of the CI job. In the server container, `node check.cjs` starts the example's services through the
// server's own code, as a check does, and runs a project container that checks them. `project` is that container's part,
// and `hold` is the child that the kill check ends with SIGKILL.

const { execFileSync, spawn } = require('child_process');
const { createRequire } = require('module');
const fs = require('fs');
const path = require('path');
const readline = require('readline');

const EXAMPLE = path.join(__dirname, 'example');
const DIST = '/app/server/dist';
const WORKTREES = '/app/worktrees';
const ROOT = path.join(WORKTREES, 'services-smoke');
const KEY = 'services-smoke';
const STEP = 'checks-0';
const ATTEMPT = 'services-smoke';
const CLI_VOLUME = 'swarmloop-cli-claude-000000000000';
const STATE_PATH = '/app/data/agent-state/services-smoke';
const PASSING = ['app', 'legacy', 'clock', 'db'];
const RESTART_WAIT_MS = 60_000;
const UNNAMED_VOLUME = /^[0-9a-f]{64}$/;
const CONTENT = { arg: 'from-arg', extra: 'from-extras', legacy: 'from-legacy', target: 'app' };

const requireServer = createRequire('/app/server/package.json');
requireServer('reflect-metadata');
const load = (file) => requireServer(`${DIST}/${file}`);

function check(ok, message) {
  if (!ok) {
    throw new Error(message);
  }
}

function equal(actual, expected, what) {
  check(actual === expected, `${what}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

/** The project container's part: the services answer through the call, as the example sets them. */
async function projectMain() {
  const url = process.env.SWARMLOOP_SERVICES_URL;
  check(url, 'SWARMLOOP_SERVICES_URL is not set in the project container');
  const post = async (route, body) => {
    const response = await fetch(`${url}${route}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const text = await response.text();
    check(response.status === 200, `${route} answered ${response.status}: ${text}`);
    return JSON.parse(text);
  };
  const exec = async (service, args) => {
    const result = await post('/exec', { service, args });
    check(result.exitCode === 0, `${service} ${args.join(' ')} exited with ${result.exitCode}: ${result.stderr}`);
    check(!result.stderr.includes('GLIBC'), `${service} ${args.join(' ')} printed a libc error: ${result.stderr}`);
    return result.stdout.trim();
  };
  equal(await exec('app', ['cat', '/srv/arg']), CONTENT.arg, 'the argument of app');
  equal(await exec('app', ['cat', '/srv/extra']), CONTENT.extra, 'the additional context of app');
  equal(await exec('app', ['cat', '/srv/target']), CONTENT.target, 'the target of app');
  equal(await exec('legacy', ['cat', '/srv/legacy.txt']), CONTENT.legacy, 'the second repository of legacy');
  equal(await exec('clock', ['date', '-u', '+%F']), '2026-01-01', 'the clock before it moves');
  fs.writeFileSync('/swarmloop/clock/now', '@2030-06-15 12:00:00\n');
  equal(await exec('clock', ['date', '-u', '+%F']), '2030-06-15', 'the clock after it moves');
  equal(await exec('app', ['cat', '/tmp/answer']), 'first', 'the code of app at its start');
  fs.writeFileSync('/swarmloop/services/app/answer', 'second\n');
  await post('/restart', { service: 'app' });
  const deadline = Date.now() + RESTART_WAIT_MS;
  let answer = await exec('app', ['cat', '/tmp/answer']);
  while (answer !== 'second') {
    check(Date.now() < deadline, `app still answers ${answer} after its restart`);
    answer = await exec('app', ['cat', '/tmp/answer']);
  }
  console.log('project: the services answer as the example sets them');
}

/** The server's part: the Nest context of the config, and the services of a check on a network of its own. */
async function openStack(repos) {
  const { NestFactory } = requireServer('@nestjs/core');
  const { SwarmloopConfigModule } = load('config/config.module.js');
  const { AppConfig } = load('config/env/env.js');
  const { Clock } = load('core/clock.js');
  const { SandboxService } = load('sandbox/sandbox.service.js');
  const { CheckNetworks } = load('sandbox/containers/check-network.js');
  const { ProjectServices } = load('environment/services/with-services.js');
  const nest = await NestFactory.createApplicationContext(SwarmloopConfigModule.forRoot(), {
    logger: ['error', 'warn'],
  });
  const config = nest.get(AppConfig);
  const clock = nest.get(Clock);
  const sandbox = new SandboxService(config, undefined, undefined, clock);
  const networks = new CheckNetworks({
    docker: (args, timeoutMs) => sandbox.run(args, timeoutMs),
    egress: () => sandbox.egress(),
    ready: (runtime) => sandbox.assertReady(runtime),
  });
  // Only the three database repositories are stand-ins: the checkout of the legacy, its `repos` document and the kept needs.
  const checkouts = { pathOf: async (name) => (name === 'legacy' ? repos.legacy.path : null) };
  const documents = { latestBody: async (key, kind) => (kind === 'repos' ? 'legacy\n' : null) };
  const keptNeeds = { load: async () => undefined, need: () => ({ memoryBytes: 0, cpus: 0 }) };
  const services = new ProjectServices(sandbox, networks, sandbox.gate, checkouts, documents, config, clock, keptNeeds);
  return { nest, sandbox, networks, services, repos, close: () => nest.close() };
}

/** Runs `use` with the services `selected` starts, on the check network of the key, as a check does. */
function runServices(stack, selected, use) {
  const { app, legacy } = stack.repos;
  const config = {
    compose: 'compose.yaml',
    use: {
      app: { code: '/srv/code' },
      legacy: { repository: 'legacy', commit: legacy.commit },
      clock: { clock: true },
      db: {},
      broken: {},
    },
  };
  const { checkServicesInput } = load('environment/services/check-input.js');
  return stack.networks.withNetwork(KEY, 'claude', (network) =>
    stack.services.withServices(
      {
        ...checkServicesInput({
          key: KEY,
          step: STEP,
          attemptId: ATTEMPT,
          prepared: { services: { config, commit: app.commit } },
          mount: { hostPath: app.path, containerPath: '/work/app' },
          cpuSlice: null,
          selected,
        }),
        network,
      },
      (scope) => use(network, scope),
    ),
  );
}

async function unnamedVolumes(sandbox) {
  const names = (await sandbox.run(['volume', 'ls', '-q'])).split('\n').map((name) => name.trim());
  return names.filter((name) => UNNAMED_VOLUME.test(name)).length;
}

/** Starts the project container beside the services, as a check's command runs, and answers its exit code. */
async function runProject(stack, network, scope) {
  const { sandbox } = stack;
  const { prepareRunTmp, runTmpDir } = load('sandbox/mounts/run-tmp.js');
  const { prepareStateDir, sandboxUserId } = load('sandbox/launch/launch.js');
  const userId = sandboxUserId();
  const tmp = await prepareRunTmp(runTmpDir('/app', KEY, STEP), userId, true);
  prepareStateDir(STATE_PATH, userId);
  const child = await sandbox.spawn({
    runtime: 'claude',
    runKey: KEY,
    step: STEP,
    attemptId: ATTEMPT,
    mounts: [{ hostPath: stack.repos.app.path, containerPath: '/work/app' }],
    tmp,
    statePath: STATE_PATH,
    network: network.name,
    allowHosts: [],
    command: [],
    userId,
    project: {
      image: `${process.env.SWARMLOOP_REGISTRY}/swarmloop-server:${process.env.SWARMLOOP_VERSION}`,
      cliVolume: CLI_VOLUME,
      path: '/usr/local/bin:/usr/bin:/bin',
      certFile: false,
      caches: [],
      services: scope.launch,
      shell: 'node /work/app/check.cjs project',
    },
  });
  child.stdout.pipe(process.stdout);
  child.stderr.pipe(process.stderr);
  return new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', resolve);
  });
}

async function passingCheck(stack, baseline) {
  const { serviceContainer } = load('sandbox/launch/service-names.js');
  await runServices(stack, PASSING, async (network, scope) => {
    for (const name of ['app', 'db']) {
      const status = (
        await stack.sandbox.run([
          'inspect',
          '--format',
          '{{.State.Health.Status}}',
          serviceContainer(network.name, name),
        ])
      ).trim();
      equal(status, 'healthy', `the health of ${name}`);
    }
    check((await unnamedVolumes(stack.sandbox)) > baseline, 'the check holds no unnamed volume of its database');
    const code = await runProject(stack, network, scope);
    check(code === 0, `the project container exited with ${code}`);
  });
  equal(await unnamedVolumes(stack.sandbox), baseline, 'unnamed volumes after the passing check');
}

async function failedStart(stack, baseline) {
  let failure;
  await runServices(stack, ['broken'], async () => undefined).catch((error) => {
    failure = error;
  });
  check(failure, 'a service that exits at once started');
  check(
    failure.message.includes('service broken') && failure.message.includes('it exited with code'),
    `the failed start does not name the service and its exit: ${failure.message}`,
  );
  equal(await unnamedVolumes(stack.sandbox), baseline, 'unnamed volumes after the failed start');
}

/** Resolves when the child prints `text` on its own line; rejects when it exits first. */
function untilLine(child, text) {
  return new Promise((resolve, reject) => {
    readline.createInterface({ input: child.stdout }).on('line', (line) => {
      if (line === text) {
        resolve();
      }
    });
    child.once('exit', (code) => reject(new Error(`the held start exited with ${code} before it printed ${text}`)));
  });
}

async function killedStart(stack, baseline) {
  const { app, legacy } = stack.repos;
  const child = spawn(process.execPath, [__filename, 'hold', app.path, app.commit, legacy.path, legacy.commit], {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const closed = new Promise((resolve) => child.once('close', resolve));
  await untilLine(child, 'ready');
  child.kill('SIGKILL');
  await closed;
  check((await unnamedVolumes(stack.sandbox)) > baseline, 'the killed start left no unnamed volume to sweep');
  await runServices(stack, PASSING, async () => undefined);
  equal(await unnamedVolumes(stack.sandbox), baseline, 'unnamed volumes after the sweep of the killed start');
}

/** Hold mode: the services of a passing check stay up until the parent kills this process. */
async function holdMain() {
  const [appPath, appCommit, legacyPath, legacyCommit] = process.argv.slice(3);
  const stack = await openStack({
    app: { path: appPath, commit: appCommit },
    legacy: { path: legacyPath, commit: legacyCommit },
  });
  await runServices(stack, PASSING, async () => {
    console.log('ready');
    await new Promise(() => undefined);
  });
}

function makeRepo(dir, fill) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  fill(dir);
  const git = (...args) =>
    execFileSync('git', ['-c', 'user.name=ci', '-c', 'user.email=ci@example.invalid', ...args], {
      cwd: dir,
      encoding: 'utf8',
    });
  git('init', '-q');
  git('add', '-A');
  git('commit', '-q', '-m', 'services-smoke');
  return { path: dir, commit: git('rev-parse', 'HEAD').trim() };
}

/** The app repository is the example with its extras; the legacy repository has only its own file, and no Dockerfile. */
function makeRepos() {
  const app = makeRepo(path.join(ROOT, 'app'), (dir) => {
    fs.cpSync(EXAMPLE, dir, { recursive: true });
    fs.mkdirSync(path.join(dir, 'extras'));
    fs.writeFileSync(path.join(dir, 'extras', 'extra.txt'), `${CONTENT.extra}\n`);
  });
  const legacy = makeRepo(path.join(ROOT, 'legacy'), (dir) => {
    fs.writeFileSync(path.join(dir, 'legacy.txt'), `${CONTENT.legacy}\n`);
  });
  fs.copyFileSync(__filename, path.join(app.path, 'check.cjs'));
  return { app, legacy };
}

function cleanup() {
  fs.rmSync(ROOT, { recursive: true, force: true });
  fs.rmSync(path.join(WORKTREES, '.tmp', KEY), { recursive: true, force: true });
  fs.rmSync(STATE_PATH, { recursive: true, force: true });
  try {
    execFileSync('docker', ['volume', 'rm', CLI_VOLUME], { stdio: 'ignore' });
  } catch {
    // The volume is a placeholder: the closing docker compose down -v does not need it.
  }
}

async function serverMain() {
  const stack = await openStack(makeRepos());
  try {
    const baseline = await unnamedVolumes(stack.sandbox);
    await passingCheck(stack, baseline);
    await failedStart(stack, baseline);
    await killedStart(stack, baseline);
    console.log('services: the services, the call, the clock and the unnamed volumes hold');
  } finally {
    cleanup();
    await stack.close();
  }
}

const mains = { project: projectMain, hold: holdMain };
const main = mains[process.argv[2]] ?? serverMain;
main().then(
  () => process.exit(0),
  (error) => {
    console.error(error instanceof Error ? (error.stack ?? error.message) : error);
    process.exit(1);
  },
);
