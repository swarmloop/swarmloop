// The policies the server writes for the proxy: by caller address, or by the port of a render lease.
import { appendFileSync, readFileSync } from 'node:fs';
import { basename, extname, join } from 'node:path';

export const POLICY_DIR = process.env.EGRESS_POLICY_DIR ?? '/policies';

/** The policy in a file, or null when there is none or it has expired. */
function readPolicy(file, now) {
  try {
    const policy = JSON.parse(readFileSync(file, 'utf8'));
    if (typeof policy.expires === 'number' && policy.expires < now) {
      return null;
    }
    return policy;
  } catch {
    return null;
  }
}

/** The policy of the container at this address, or null when there is none or it has expired. */
export function policyFor(address, dir = POLICY_DIR, now = Date.now()) {
  const ip = String(address ?? '').replace(/^::ffff:/, '');
  if (!/^[0-9.]+$/.test(ip) && !/^[0-9a-f:]+$/i.test(ip)) {
    return null;
  }
  return readPolicy(join(dir, `${ip}.json`), now);
}

/** The policy of the lease that holds this port, or null when no lease does or it has expired. */
export function portPolicyFor(port, dir = POLICY_DIR, now = Date.now()) {
  return Number.isInteger(port) ? readPolicy(join(dir, `port-${port}.json`), now) : null;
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
 * The policy of a request, from where it arrived. A request that sends proxy credentials is refused: nothing is a
 * lease by credentials. On a lease port (`lease` names the render address) a request is taken only when it arrived on
 * that address, and its policy is the lease of the port. Anywhere else the policy of the caller's address applies.
 */
export function resolvePolicy(headers, socket, dir, lease) {
  if (headers['proxy-authorization'] !== undefined) {
    return { refused: 'credentials' };
  }
  if (lease) {
    const local = String(socket.localAddress ?? '').replace(/^::ffff:/, '');
    if (local !== lease.renderAddress) {
      return { refused: 'address' };
    }
    const policy = portPolicyFor(socket.localPort, dir);
    return policy ? { policy, lease: `port-${socket.localPort}` } : { policy };
  }
  return { policy: policyFor(socket.remoteAddress, dir) };
}

const FONT_TYPES = { '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.otf': 'font/otf' };

/**
 * The copy of a font file that the lease holds for a request, or null. A request names a font by the file name at the
 * end of its path, percent-decoded; the policy names the render's fonts and the copies the server made beside it.
 */
export function fontOf(policy, url, dir) {
  let name;
  try {
    name = basename(decodeURIComponent(url.pathname));
  } catch {
    return null;
  }
  const entry = (Array.isArray(policy?.fonts) ? policy.fonts : []).findLast((font) => font.name === name);
  if (!entry) {
    return null;
  }
  return {
    path: join(dir, basename(entry.file)),
    type: FONT_TYPES[extname(name).toLowerCase()] ?? 'application/octet-stream',
  };
}

export function log(event, fields) {
  process.stdout.write(`${JSON.stringify({ event, ...fields })}\n`);
}

/** One line per request of a port lease, allowed or refused, for the run's capture log. */
export function record(dir, lease, policy, method, host, verdict) {
  if (!lease) {
    return;
  }
  // A request can end after its lease did, and the next lease of the port reads this log: each line names its lease.
  const line = { time: new Date().toISOString(), method, host, verdict, run: policy.run, leaseId: policy.id };
  try {
    appendFileSync(join(dir, `${lease}.log`), `${JSON.stringify(line)}\n`);
  } catch (error) {
    log('log failed', { lease, reason: error.message });
  }
}
