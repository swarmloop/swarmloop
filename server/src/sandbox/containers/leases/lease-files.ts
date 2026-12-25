import { randomInt } from 'crypto';
import { chownSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'fs';
import { basename, join } from 'path';
import { SwarmloopError } from '../../../core/errors/swarmloop-error';

/** A policy that is still valid but old enough that its container should be on the network by now. */
interface IdlePolicy {
  file: string;
  ip: string;
}

/** Writes a policy that does not exist yet, readable by `reader` only. Returns false when the file is taken. */
export function writePolicyFile(file: string, body: string | Uint8Array, reader: number, own: number): boolean {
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

/** A font file of a render lease: its name in a request, and the copy of it beside the policy. */
export interface LeaseFont {
  name: string;
  file: string;
}

/**
 * Copies each font file beside a port lease's policy as `<base>.font-<i>`, readable by the proxy's user only, so the
 * proxy can answer a request for it. A copy that cannot be made removes the ones already made and throws.
 */
export function copyFontFiles(files: LeaseFiles, base: string, fonts: string[]): LeaseFont[] {
  const copies: LeaseFont[] = [];
  try {
    for (const [index, font] of fonts.entries()) {
      const file = `${base}.font-${index}`;
      // Listed before it is written, so a copy that fails half way (its chown) is removed with the others.
      copies.push({ name: basename(font), file });
      if (!writePolicyFile(join(files.dir, file), readFileSync(font), files.reader, files.own)) {
        throw new SwarmloopError('the egress lease already exists');
      }
    }
  } catch (error) {
    removeFontFiles(files.dir, copies);
    throw error;
  }
  return copies;
}

export function removeFontFiles(dir: string, fonts: LeaseFont[]): void {
  for (const font of fonts) {
    removePolicyFile(join(dir, font.file));
  }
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

/** The two doors of the proxy: `cdp-` leads to a check's browser, `call-` to the handler of a network's services. */
type DoorPrefix = 'cdp-' | 'call-';

const DOOR_PREFIXES: readonly DoorPrefix[] = ['cdp-', 'call-'];

/**
 * The door of a network: `<prefix><door>.json` names the target (the browser for `cdp-`, the services' handler for
 * `call-`) that the proxy's address on that network leads to.
 * An address can come back (Docker reuses subnets, a dead server leaves its file), so a file of the same door is replaced.
 */
export function writeDoorFile(
  files: LeaseFiles,
  prefix: DoorPrefix,
  door: string,
  target: string,
  now: number,
  ttlMs: number,
): { release: () => void } {
  const file = join(files.dir, `${prefix}${door}.json`);
  removePolicyFile(file);
  const body = `${JSON.stringify({ target, expiresAt: now + ttlMs })}\n`;
  if (!writePolicyFile(file, body, files.reader, files.own)) {
    throw new SwarmloopError(`the door ${prefix}${door} already exists`);
  }
  return { release: () => removePolicyFile(file) };
}

/**
 * Drops the policies that expired, and returns those that outlived their grace time: a server killed mid-step leaves
 * its files behind. A fresh file is kept, because its container may not have started yet. A request log goes with
 * its expired policy; a port lease file is swept the same way.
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

/** A door file names a browser or a handler, not a container, and ends at `expiresAt`. */
function isDoorFile(name: string): boolean {
  return DOOR_PREFIXES.some((prefix) => name.startsWith(prefix));
}

/** Only a policy named for an address can be idle; a port lease or a door has no container address. */
function isIpPolicy(name: string): boolean {
  return /^\d{1,3}(\.\d{1,3}){3}\.json$/.test(name);
}
