import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const USAGE = 'usage: node scripts/check-cli-launches.mjs <registry> <tag>';
const LIMIT_MS = 60_000;
const DOCKER_FAILED = 125;
// Claude Code and Cursor word an unknown argument one way, Codex another.
const UNKNOWN_ARGUMENT = [/error: unknown option '[^']*'/, /error: unexpected argument '[^']*' found/];

/** The first output line in which a CLI says it does not know an argument, or null. */
export function unknownArgument(output) {
  for (const line of output.split('\n')) {
    if (UNKNOWN_ARGUMENT.some((pattern) => pattern.test(line))) {
      return line.trim();
    }
  }
  return null;
}

/**
 * What is wrong with one launch, from the result of its `docker run` plus its image, or null.
 * Any exit, error or time limit that is not an unknown argument is null: the CLI read its arguments.
 */
export function launchFailure(runtime, launch, result) {
  const line = unknownArgument(`${result.stdout ?? ''}\n${result.stderr ?? ''}`);
  if (line) {
    return `${runtime} ${launch}: ${line}`;
  }
  if (result.status === DOCKER_FAILED) {
    return `${runtime} ${launch}: docker could not run ${result.image}: ${(result.stderr ?? '').trim()}`;
  }
  return null;
}

function runLaunch(registry, tag, runtime, command, launch, args) {
  const image = `${registry}/swarmloop-agent-${runtime}:${tag}`;
  const name = `cli-launch-${runtime}-${launch}-${process.pid}`;
  // No -e flag and no env file: the container has no credential, so each CLI stops at its sign-in error.
  const result = spawnSync('docker', ['run', '--rm', '--network', 'none', '--name', name, image, command, ...args], {
    encoding: 'utf8',
    timeout: LIMIT_MS,
  });
  if (result.error?.code === 'ETIMEDOUT') {
    spawnSync('docker', ['rm', '-f', name]);
  }
  return { ...result, image };
}

function main() {
  const [registry, tag] = process.argv.slice(2);
  if (!registry || !tag) {
    console.error(USAGE);
    process.exit(2);
  }
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const recorded = JSON.parse(readFileSync(join(root, 'docker/sandbox/cli-launches.json'), 'utf8'));
  const failures = [];
  let checked = 0;
  for (const [runtime, { command, launches }] of Object.entries(recorded)) {
    for (const [launch, args] of Object.entries(launches)) {
      checked += 1;
      const failure = launchFailure(runtime, launch, runLaunch(registry, tag, runtime, command, launch, args));
      if (failure) {
        failures.push(failure);
      }
    }
  }
  for (const failure of failures) {
    console.error(failure);
  }
  if (failures.length > 0) {
    process.exit(1);
  }
  console.log(`${checked} launches read their arguments in the ${tag} images`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main();
}
