import { randomBytes, randomInt } from 'crypto';
import { chownSync, existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'fs';
import { join } from 'path';
import { SwarmloopError } from '../../core/errors/swarmloop-error';

/** A policy that is still valid but old enough that its container should be on the network by now. */
interface IdlePolicy {
  file: string;
  ip: string;
}

/** Writes a policy that does not exist yet, readable by `reader` only. Returns false when the file is taken. */
function writePolicyFile(file: string, body: string, reader: number, own: number): boolean {
  try {
    writeFileSync(file, body, { flag: 'wx', mode: 0o600 });
  } catch {
    return false;
  }
  if (reader !== own) {
    chownSync(file, reader, reader);
  }
  return true;
}

export function removePolicyFile(file: string): void {
  rmSync(file, { force: true });
}

/** Where the policies are kept and who owns them: the proxy's user reads them, this process writes them. */
export interface LeaseFiles {
  dir: string;
  reader: number;
  own: number;
}

/** A free address with its policy written before the container exists, so the first request already has it. */
export function writeAddressLease(
  files: LeaseFiles,
  policy: object,
  now: number,
  ttlMs: number,
): { ip: string; release: () => void } {
  const body = `${JSON.stringify({ ...policy, issued: now, expires: now + ttlMs })}\n`;
  for (let attempt = 0; attempt < 64; attempt += 1) {
    const ip = `198.18.${randomInt(1, 251)}.${randomInt(1, 255)}`;
    const file = join(files.dir, `${ip}.json`);
    if (writePolicyFile(file, body, files.reader, files.own)) {
      return { ip, release: () => removePolicyFile(file) };
    }
  }
  throw new SwarmloopError('no free sandbox address');
}

/** A lease that the client names with credentials. Releasing it returns the proxy's log of its requests. */
export function writeCredentialLease(
  files: LeaseFiles,
  policy: object,
  now: number,
  ttlMs: number,
): { username: string; password: string; release: () => string } {
  const username = `lease-${randomBytes(9).toString('base64url')}`;
  const password = randomBytes(24).toString('base64url');
  const body = `${JSON.stringify({ ...policy, password, issued: now, expires: now + ttlMs })}\n`;
  const file = join(files.dir, `${username}.json`);
  if (!writePolicyFile(file, body, files.reader, files.own)) {
    throw new SwarmloopError('the egress lease already exists');
  }
  const log = join(files.dir, `${username}.log`);
  return {
    username,
    password,
    release: () => {
      const text = existsSync(log) ? readFileSync(log, 'utf8') : '';
      removePolicyFile(file);
      removePolicyFile(log);
      return text;
    },
  };
}

/**
 * The door of a check network: `cdp-<door>.json` names the browser that the proxy's address on that network leads to.
 * An address can come back (Docker reuses subnets, a dead server leaves its file), so a file of the same door is replaced.
 */
export function writeDoorFile(
  files: LeaseFiles,
  door: string,
  target: string,
  now: number,
  ttlMs: number,
): { release: () => void } {
  const file = join(files.dir, `cdp-${door}.json`);
  removePolicyFile(file);
  const body = `${JSON.stringify({ target, expiresAt: now + ttlMs })}\n`;
  if (!writePolicyFile(file, body, files.reader, files.own)) {
    throw new SwarmloopError('the browser door already exists');
  }
  return { release: () => removePolicyFile(file) };
}

/**
 * Drops the policies that expired, and returns those that outlived their grace time: a server killed mid-step leaves
 * its files behind. A fresh file is kept, because its container may not have started yet. A request log goes with
 * its expired policy.
 */
export function dropExpired(dir: string, now: number, ttlMs: number, graceMs: number): IdlePolicy[] {
  const idle: IdlePolicy[] = [];
  for (const name of readdirSync(dir)) {
    if (!name.endsWith('.json')) {
      continue;
    }
    const file = join(dir, name);
    try {
      const policy = JSON.parse(readFileSync(file, 'utf8')) as {
        issued?: number;
        expires?: number;
        expiresAt?: number;
      };
      const expires = (isDoorFile(name) ? policy.expiresAt : policy.expires) ?? 0;
      if (expires < now) {
        removePolicyFile(file);
        removePolicyFile(file.replace(/\.json$/, '.log'));
      } else if ((policy.issued ?? expires - ttlMs) < now - graceMs && isIpPolicy(name)) {
        idle.push({ file, ip: name.replace(/\.json$/, '') });
      }
    } catch {
      continue;
    }
  }
  return idle;
}

/** A door file names a browser, not a container, and ends at `expiresAt`. */
function isDoorFile(name: string): boolean {
  return name.startsWith('cdp-');
}

/** Only a policy named for an address can be idle; a credential policy has no container address. */
function isIpPolicy(name: string): boolean {
  return /^\d{1,3}(\.\d{1,3}){3}\.json$/.test(name);
}
