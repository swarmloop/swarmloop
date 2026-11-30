import { chownSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'fs';
import { join } from 'path';

/** A policy that is still valid but old enough that its container should be on the network by now. */
interface IdlePolicy {
  file: string;
  ip: string;
}

/** Writes a policy that does not exist yet, readable by `reader` only. Returns false when the file is taken. */
export function writePolicyFile(file: string, body: string, reader: number, own: number): boolean {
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
      const policy = JSON.parse(readFileSync(file, 'utf8')) as { issued?: number; expires?: number };
      const expires = policy.expires ?? 0;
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

/** Only a policy named for an address can be idle; a credential policy has no container address. */
function isIpPolicy(name: string): boolean {
  return /^\d{1,3}(\.\d{1,3}){3}\.json$/.test(name);
}
