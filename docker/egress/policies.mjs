// The policies the server writes for the proxy: by caller address, or by the credentials of a lease.
import { timingSafeEqual } from 'node:crypto';
import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const POLICY_DIR = process.env.EGRESS_POLICY_DIR ?? '/policies';

/** The policy of the container at this address, or null when there is none or it has expired. */
export function policyFor(address, dir = POLICY_DIR, now = Date.now()) {
  const ip = String(address ?? '').replace(/^::ffff:/, '');
  if (!/^[0-9.]+$/.test(ip) && !/^[0-9a-f:]+$/i.test(ip)) {
    return null;
  }
  try {
    const policy = JSON.parse(readFileSync(join(dir, `${ip}.json`), 'utf8'));
    if (typeof policy.expires === 'number' && policy.expires < now) {
      return null;
    }
    return policy;
  } catch {
    return null;
  }
}

/** An entry is a host name, or `*.domain` for the domain and every name below it. */
export function allowed(policy, host) {
  const name = String(host ?? '')
    .toLowerCase()
    .replace(/\.$/, '');
  return (policy?.hosts ?? []).some((entry) => {
    const rule = String(entry).toLowerCase();
    if (rule.startsWith('*.')) {
      const domain = rule.slice(2);
      return name === domain || name.endsWith(`.${domain}`);
    }
    return name === rule;
  });
}

/**
 * Whether the secret a request sent is the lease's. The secret is a random token of a fixed length, so its length is no
 * secret; equal lengths are compared in constant time.
 */
function sameSecret(expected, given) {
  const a = Buffer.from(expected);
  const b = Buffer.from(given);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** The lease named by `Proxy-Authorization: Basic` and its policy, or null when it is unknown, expired or wrong. */
function leaseFor(header, dir, now) {
  const match = /^Basic\s+(\S+)$/i.exec(String(header));
  const text = match ? Buffer.from(match[1], 'base64').toString('utf8') : '';
  const cut = text.indexOf(':');
  const name = text.slice(0, Math.max(cut, 0));
  if (!/^[A-Za-z0-9_-]+$/.test(name)) {
    return null;
  }
  try {
    const policy = JSON.parse(readFileSync(join(dir, `${name}.json`), 'utf8'));
    const expired = typeof policy.expires === 'number' && policy.expires < now;
    if (expired || typeof policy.password !== 'string') {
      return null;
    }
    return sameSecret(policy.password, text.slice(cut + 1)) ? { name, policy } : null;
  } catch {
    return null;
  }
}

/**
 * The policy of a request. Credentials name a lease and never fall back to the address: a request that sends some
 * and gets them wrong is refused. Without credentials the policy of the caller's address applies, as before.
 */
export function resolvePolicy(headers, address, dir) {
  const header = headers['proxy-authorization'];
  if (header === undefined) {
    return { policy: policyFor(address, dir) };
  }
  const lease = leaseFor(header, dir, Date.now());
  return lease ? { policy: lease.policy, lease: lease.name } : { refused: true };
}

export function log(event, fields) {
  process.stdout.write(`${JSON.stringify({ event, ...fields })}\n`);
}

/** One line per request of a credential lease, allowed or refused, for the run's capture log. */
export function record(dir, lease, policy, method, host, verdict) {
  if (!lease) {
    return;
  }
  const line = { time: new Date().toISOString(), method, host, verdict, run: policy.run };
  try {
    appendFileSync(join(dir, `${lease}.log`), `${JSON.stringify(line)}\n`);
  } catch (error) {
    log('log failed', { lease, reason: error.message });
  }
}
