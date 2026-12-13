import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const script = join(import.meta.dirname, 'move-to-volumes.sh');
const git = (cwd, ...args) =>
  execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@localhost', ...args], { encoding: 'utf8' });

// Every path, mode and content under a folder, to show the old folders did not change.
function snapshot(dir) {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .map((entry) => {
      const path = join(entry.parentPath, entry.name);
      return `${path}:${entry.isFile() ? readFileSync(path, 'utf8') : ''}:${statSync(path).mode}`;
    })
    .sort();
}

// Paths that stand for /checkouts and /app/worktrees hold a clone with a locked worktree and a table-only repository;
// they are then moved aside as the old host folders and the volume paths are left empty.
function installation() {
  const base = mkdtempSync(join(tmpdir(), 'swarmloop-move-'));
  const checkouts = join(base, 'checkouts');
  const worktrees = join(base, 'worktrees');
  const origin = join(base, 'origin.git');
  mkdirSync(checkouts);
  mkdirSync(join(worktrees, 'run1'), { recursive: true });
  mkdirSync(join(worktrees, '.tmp'));
  writeFileSync(join(worktrees, '.tmp', 'x'), 'tmp\n');
  git(base, 'init', '-q', '--bare', origin);
  git(base, 'clone', '-q', origin, join(checkouts, 'demo'));
  writeFileSync(join(checkouts, 'demo', 'a.txt'), 'one\n');
  git(join(checkouts, 'demo'), 'add', '.');
  git(join(checkouts, 'demo'), 'commit', '-qm', 'first');
  git(join(checkouts, 'demo'), 'worktree', 'add', '-q', '--lock', '-b', 'run1', join(worktrees, 'run1', 'demo'));
  git(base, 'clone', '-q', origin, join(checkouts, 'tableonly'));
  writeFileSync(join(checkouts, 'tableonly', 'b.txt'), 'two\n');
  git(join(checkouts, 'tableonly'), 'add', '.');
  git(join(checkouts, 'tableonly'), 'commit', '-qm', 'second');
  rmSync(join(checkouts, 'demo', 'a.txt'));
  const data = join(base, 'data');
  mkdirSync(data);
  const db = new DatabaseSync(join(data, 'swarmloop.sqlite'));
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('CREATE TABLE checkouts (id integer PRIMARY KEY, name varchar NOT NULL, path text NOT NULL)');
  db.prepare('INSERT INTO checkouts (name, path) VALUES (?, ?)').run('tableonly', '/checkouts/tableonly');
  db.close();
  mkdirSync(join(data, 'run-logs', 'run1'), { recursive: true });
  writeFileSync(join(data, 'run-logs', 'run1', 'log'), 'log line\n');
  mkdirSync(join(data, 'backups'));
  writeFileSync(join(data, 'backups', 'b1.sqlite.gz'), 'backup\n');
  writeFileSync(join(data, 'swarmloop.sqlite.sessions'), 'session\n');
  mkdirSync(join(data, 'agent-state', 'run1', 'implement'), { recursive: true });
  writeFileSync(join(data, 'agent-state', 'run1', 'implement', '.profile'), 'profile\n', { mode: 0o644 });
  writeFileSync(join(data, 'agent-state', 'run1', 'implement', '.claude.json'), '{}\n', { mode: 0o600 });
  writeFileSync(join(data, 'agent-state', 'run1', 'note'), 'note\n');
  chmodSync(data, 0o555);
  const old = join(base, 'old');
  mkdirSync(old);
  renameSync(checkouts, join(old, 'checkouts'));
  renameSync(worktrees, join(old, 'worktrees'));
  mkdirSync(checkouts);
  mkdirSync(worktrees);
  const volumeData = join(base, 'volume-data');
  mkdirSync(volumeData);
  const chownLog = join(base, 'chown.log');
  const bin = fakeCommands(join(base, 'bin'), { chown: 'echo "$*" >> "$CHOWN_LOG"' });
  return { base, checkouts, worktrees, old, data, volumeData, chownLog, bin };
}

// Executable bash fakes, one per command name, in a new folder to put first on PATH.
function fakeCommands(folder, bodies) {
  mkdirSync(folder, { recursive: true });
  for (const [name, body] of Object.entries(bodies)) {
    writeFileSync(join(folder, name), `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 });
  }
  return folder;
}

function chownsOf(site) {
  return existsSync(site.chownLog) ? readFileSync(site.chownLog, 'utf8').trim().split('\n') : [];
}

// cp -a copies the read-only mode of the old data folder onto the volume folder.
function restoreModes(site) {
  chmodSync(site.data, 0o755);
  chmodSync(site.volumeData, 0o755);
}

function rowsOf(file) {
  const db = new DatabaseSync(file);
  try {
    return db
      .prepare('SELECT name FROM checkouts')
      .all()
      .map((row) => row.name);
  } finally {
    db.close();
  }
}

function startInside(site, env = {}) {
  return spawnSync('bash', [script, 'inside'], {
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${site.bin}:${process.env.PATH}`,
      CHOWN_LOG: site.chownLog,
      SWARMLOOP_UID: '4321',
      OLD_WORKTREES: join(site.old, 'worktrees'),
      OLD_CHECKOUTS: join(site.old, 'checkouts'),
      OLD_DATA: site.data,
      DATA: site.volumeData,
      WORKTREES: site.worktrees,
      CHECKOUTS: site.checkouts,
      HOST_CHECKOUTS_ROOT: '/host/code',
      ...env,
    },
  });
}

function runInside(site, env) {
  const result = startInside(site, env);
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

test('copies worktrees and clones into the volumes, leaves the old folders alone and prints the cleanup commands', () => {
  const site = installation();
  try {
    const before = [snapshot(join(site.old, 'worktrees')), snapshot(join(site.old, 'checkouts')), snapshot(site.data)];
    const output = runInside(site);
    const worktree = join(site.worktrees, 'run1', 'demo');

    assert.match(git(worktree, 'status', '--short'), /^$/);
    assert.match(git(worktree, 'log', '--oneline'), /first/);
    assert.equal(
      readFileSync(join(worktree, '.git'), 'utf8').trim(),
      `gitdir: ${site.checkouts}/demo/.git/worktrees/demo`,
    );
    assert.ok(existsSync(join(site.checkouts, 'tableonly', '.git')));
    assert.equal(readFileSync(join(site.checkouts, 'demo', 'a.txt'), 'utf8'), 'one\n');
    assert.equal(readFileSync(join(site.checkouts, 'tableonly', 'b.txt'), 'utf8'), 'two\n');
    assert.deepEqual(
      [snapshot(join(site.old, 'worktrees')), snapshot(join(site.old, 'checkouts')), snapshot(site.data)],
      before,
    );

    assert.match(output, /Copied run folder run1/);
    assert.match(output, /Copied run folder \.tmp/);
    assert.equal(readFileSync(join(site.worktrees, '.tmp', 'x'), 'utf8'), 'tmp\n');
    assert.match(output, /Copied the data folder/);
    assert.equal(readFileSync(join(site.volumeData, 'run-logs', 'run1', 'log'), 'utf8'), 'log line\n');
    assert.equal(readFileSync(join(site.volumeData, 'backups', 'b1.sqlite.gz'), 'utf8'), 'backup\n');
    assert.equal(readFileSync(join(site.volumeData, 'swarmloop.sqlite.sessions'), 'utf8'), 'session\n');
    chmodSync(site.volumeData, 0o755);
    assert.deepEqual(rowsOf(join(site.volumeData, 'swarmloop.sqlite')), ['tableonly']);
    assert.match(output, /Agent homes given to user 4321: 1/);
    assert.deepEqual(chownsOf(site), [`-R 4321:4321 ${site.volumeData}/agent-state/run1/implement`]);
    const home = join(site.volumeData, 'agent-state', 'run1', 'implement');
    assert.equal(readFileSync(join(home, '.profile'), 'utf8'), 'profile\n');
    assert.equal(statSync(join(home, '.profile')).mode & 0o777, 0o644);
    assert.equal(readFileSync(join(home, '.claude.json'), 'utf8'), '{}\n');
    assert.equal(statSync(join(home, '.claude.json')).mode & 0o777, 0o600);
    assert.match(output, /host data folder can be deleted/);
    assert.match(output, /Copied repository demo/);
    assert.match(output, /Copied repository tableonly/);
    assert.match(output, /host folders are left/);
    assert.ok(output.includes(`git -C /host/code/demo worktree unlock ${worktree}`));
    assert.ok(output.includes('git -C /host/code/demo worktree prune'));
    assert.ok(output.includes('git -C /host/code/tableonly worktree prune'));
    assert.ok(!output.includes('/host/code/tableonly worktree unlock'));
  } finally {
    restoreModes(site);
    rmSync(site.base, { recursive: true, force: true });
  }
});

test('skips and reports a repository that is already in the volume', () => {
  const site = installation();
  try {
    cpSync(join(site.old, 'checkouts', 'tableonly'), join(site.checkouts, 'tableonly'), { recursive: true });
    const output = runInside(site);
    assert.match(output, /Skipped repository tableonly: it is already in the volume/);
    assert.match(output, /Copied repository demo/);
  } finally {
    restoreModes(site);
    rmSync(site.base, { recursive: true, force: true });
  }
});

test('a second run copies nothing and overwrites nothing changed in the volumes', () => {
  const site = installation();
  try {
    runInside(site);
    restoreModes(site);
    writeFileSync(join(site.worktrees, 'run1', 'mine'), 'changed in the volume\n');
    writeFileSync(join(site.volumeData, 'run-logs', 'run1', 'log'), 'new line\n');
    const db = new DatabaseSync(join(site.volumeData, 'swarmloop.sqlite'));
    db.prepare('INSERT INTO checkouts (name, path) VALUES (?, ?)').run('later', '/checkouts/later');
    db.close();
    const before = [snapshot(site.worktrees), snapshot(site.checkouts)];

    const output = runInside(site);

    assert.ok(!/^Copied/m.test(output), output);
    assert.match(output, /Skipped run folder run1: it is already in the volume/);
    assert.match(output, /The data volume already holds a database; the data folder is not copied\./);
    assert.deepEqual([snapshot(site.worktrees), snapshot(site.checkouts)], before);
    assert.equal(readFileSync(join(site.volumeData, 'run-logs', 'run1', 'log'), 'utf8'), 'new line\n');
    assert.deepEqual(rowsOf(join(site.volumeData, 'swarmloop.sqlite')), ['tableonly', 'later']);
    assert.equal(chownsOf(site).length, 1, 'only the first run gave the agent homes away');
    assert.ok(!output.includes('Agent homes given'), output);
  } finally {
    restoreModes(site);
    rmSync(site.base, { recursive: true, force: true });
  }
});

test('skips the data folder when the volume already holds a database', () => {
  const site = installation();
  try {
    writeFileSync(join(site.volumeData, 'swarmloop.sqlite'), 'volume database');
    const output = runInside(site);
    assert.match(output, /The data volume already holds a database; the data folder is not copied\./);
    assert.equal(readFileSync(join(site.volumeData, 'swarmloop.sqlite'), 'utf8'), 'volume database');
    assert.deepEqual(readdirSync(site.volumeData), ['swarmloop.sqlite']);
    assert.deepEqual(chownsOf(site), []);
    assert.ok(!output.includes('Agent homes given'), output);
  } finally {
    restoreModes(site);
    rmSync(site.base, { recursive: true, force: true });
  }
});

test('takes the sandbox user from the defaults file when the server uid is not a positive number', () => {
  const site = installation();
  try {
    const defaults = join(site.base, 'defaults.env');
    writeFileSync(defaults, 'SWARMLOOP_UID=1000\nSWARMLOOP_UID=2468\nOTHER=1\n');
    const output = runInside(site, { SWARMLOOP_UID: '0', DEFAULTS_FILE: defaults });
    assert.match(output, /Agent homes given to user 2468: 1/);
    assert.deepEqual(chownsOf(site), [`-R 2468:2468 ${site.volumeData}/agent-state/run1/implement`]);
  } finally {
    restoreModes(site);
    rmSync(site.base, { recursive: true, force: true });
  }
});

test('stops before copying when no sandbox user id is known', () => {
  const site = installation();
  try {
    const result = startInside(site, { SWARMLOOP_UID: '0', DEFAULTS_FILE: join(site.base, 'missing.env') });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /No sandbox user id: set SWARMLOOP_UID, then run this again\./);
    assert.deepEqual(readdirSync(site.volumeData), []);
    assert.deepEqual(chownsOf(site), []);
  } finally {
    restoreModes(site);
    rmSync(site.base, { recursive: true, force: true });
  }
});

test("starts the throwaway container from the server image alone with the server's sandbox user", () => {
  const base = mkdtempSync(join(tmpdir(), 'swarmloop-outside-'));
  try {
    const installFolder = join(base, 'install');
    mkdirSync(installFolder);
    const runLog = join(base, 'run.log');
    const images = ['agent-claude', 'agent-codex', 'agent-cursor', 'egress'];
    const bin = fakeCommands(join(base, 'bin'), {
      docker: `case "$1 $2" in
  "compose ps") ;;
  "compose config")
    if [ "$3" = --images ]; then
      printf '%s\\n' swarmloop-agent-codex swarmloop-egress swarmloop-server swarmloop-agent-cursor swarmloop-agent-claude
    else
      cat <<'YAML'
name: swarmloop
services:
${images.map((name) => `  ${name}:\n    image: swarmloop-${name}`).join('\n')}
  server:
    depends_on:
      egress:
        condition: service_started
    environment:
      SWARMLOOP_HOME: /app
      SWARMLOOP_UID: "1234"
    image: swarmloop-server
    pull_policy: build
volumes:
  data:
    name: swarmloop-data
YAML
    fi ;;
  "volume create") eval "echo \\"\\\${$#}\\"" ;;
  run*) shift; printf '%s\\n' "$@" > "$RUN_LOG" ;;
esac`,
    });
    const result = spawnSync('bash', [script, installFolder], {
      encoding: 'utf8',
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, RUN_LOG: runLog },
    });
    assert.equal(result.status, 0, result.stderr);

    const args = readFileSync(runLog, 'utf8').trim().split('\n');
    assert.equal(args[args.indexOf('/move-to-volumes.sh') - 1], 'swarmloop-server');
    assert.equal(args[args.indexOf('SWARMLOOP_UID=1234') - 1], '-e');
    for (const name of images) assert.ok(!args.includes(`swarmloop-${name}`), args.join(' '));
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
