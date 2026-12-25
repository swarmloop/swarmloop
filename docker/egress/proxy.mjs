// The only way out of a swarmloop sandbox. Every sandbox container has a fixed address on an internal network, and
// the server writes a policy for that address before the container starts: the hosts it may reach and, for model
// APIs that allow it, the real key. The container itself only gets a placeholder key.
//
// :3128  forward proxy. CONNECT host:443 (and plain http:// requests) only to the hosts of the policy.
// :3129  model API. Requests are sent to the policy's upstream with the real key in place of the placeholder.
// :9222  the CDP door, and :9223 the call door (door.mjs): each forwards a request at the proxy's address on a network
//        only to the target the server wrote for that address.
// lease ports (EGRESS_LEASE_PORTS, a first-last range)  the same proxy for the renderer: each port is one render lease,
//        taken only on the render address (EGRESS_RENDER_ADDRESS), with the policy of the lease that holds the port. A
//        plain http request for a font file of that lease is answered from the copy the server made beside the policy.
import { lookup as resolveName } from 'node:dns/promises';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import { CDP_DOOR_PORT, SERVICE_DOOR_PORT, createDoorServer } from './door.mjs';
import { POLICY_DIR, allowed, fontOf, log, policyFor, record, resolvePolicy } from './policies.mjs';

const PROXY_PORT = Number(process.env.EGRESS_PROXY_PORT ?? 3128);
const API_PORT = Number(process.env.EGRESS_API_PORT ?? 3129);
const HOP_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

/**
 * The subnets of every network this proxy is attached to, read from its own interfaces when asked: the sandbox network,
 * the render network and each check network a capture connects for its call. Loopback is the proxy itself and is left out.
 */
export function attachedNetworks(interfaces = os.networkInterfaces()) {
  const subnets = new net.BlockList();
  for (const entries of Object.values(interfaces)) {
    for (const entry of entries ?? []) {
      if (!entry.internal && entry.cidr) {
        const [base, prefix] = entry.cidr.split('/');
        subnets.addSubnet(base, Number(prefix), entry.family === 'IPv6' ? 'ipv6' : 'ipv4');
      }
    }
  }
  return subnets;
}

function onNetwork(subnets, address) {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  return mapped ? subnets.check(mapped[1], 'ipv4') : subnets.check(address, address.includes(':') ? 'ipv6' : 'ipv4');
}

/**
 * A lookup that gives only the addresses checked here, so a name cannot resolve to something else between the check
 * and the connection. It is null when the name resolves into a network the proxy is attached to, such as the name that
 * Docker's DNS gives the swarmloop server or another run's serve container. An address that the policy names itself,
 * such as the serve container of a render lease, is its own name and passes.
 */
export async function pinnedLookup(host, lookup, networks = attachedNetworks) {
  const name = String(host).toLowerCase().replace(/\.$/, '');
  const addresses = await lookup(name, { all: true });
  const subnets = networks();
  const inside = addresses.some(({ address }) => address !== name && onNetwork(subnets, address));
  if (inside || addresses.length === 0) {
    return null;
  }
  return (_host, options, callback) =>
    options.all ? callback(null, addresses) : callback(null, addresses[0].address, addresses[0].family);
}

function splitHostPort(target, fallbackPort) {
  const match = /^\[?([^\]]+?)\]?(?::(\d+))?$/.exec(target ?? '');
  return match ? { host: match[1], port: Number(match[2] ?? fallbackPort) } : null;
}

// With no policy for the caller the request is refused with 403, as for any host outside the policy.
const NO_POLICY = 'no policy';

// A name that does not resolve is not a refusal: the client is told the gateway could not reach it.
const NO_ADDRESS = 'no address';

function deny(socket, address, host, reason) {
  log('denied', { from: address, host, reason });
  const status = reason === NO_ADDRESS ? 'HTTP/1.1 502 Bad Gateway' : 'HTTP/1.1 403 Forbidden';
  socket.end(`${status}\r\ncontent-type: text/plain\r\n\r\nswarmloop egress: ${host} is not allowed (${reason})\n`);
}

function forwardHeaders(headers) {
  const out = {};
  for (const [name, value] of Object.entries(headers)) {
    if (!HOP_HEADERS.has(name.toLowerCase())) {
      out[name] = value;
    }
  }
  return out;
}

/** The pinned lookup of an allowed host, or why there is none: 'host' when it leads into our networks, or no address. */
async function reach(host, lookup, networks) {
  try {
    const pinned = await pinnedLookup(host, lookup, networks);
    return pinned ? { pinned } : { reason: 'host' };
  } catch {
    return { reason: NO_ADDRESS };
  }
}

function refuseHttp(res, address, host, reason) {
  log('denied', { from: address, host, reason });
  const status = reason === NO_ADDRESS ? 502 : 403;
  res.writeHead(status, { 'content-type': 'text/plain' }).end(`swarmloop egress: ${host} is not allowed (${reason})\n`);
}

function forwardHttp(req, res, url, pinned) {
  const upstream = http.request(
    {
      host: url.hostname,
      port: url.port || 80,
      path: `${url.pathname}${url.search}`,
      method: req.method,
      headers: forwardHeaders(req.headers),
      lookup: pinned,
    },
    (answer) => {
      res.writeHead(answer.statusCode ?? 502, forwardHeaders(answer.headers));
      answer.pipe(res);
    },
  );
  upstream.on('error', (error) => {
    if (res.headersSent) {
      res.destroy();
    } else {
      res.writeHead(502).end(`swarmloop egress: ${error.message}\n`);
    }
  });
  req.pipe(upstream);
}

function tunnelTo(socket, head, target, pinned) {
  const outbound = net.connect({ host: target.host, port: target.port, lookup: pinned }, () => {
    socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    if (head?.length) {
      outbound.write(head);
    }
    outbound.pipe(socket);
    socket.pipe(outbound);
  });
  const close = () => {
    outbound.destroy();
    socket.destroy();
  };
  outbound.on('error', (error) => {
    if (!socket.destroyed) {
      socket.end(`HTTP/1.1 502 Bad Gateway\r\n\r\nswarmloop egress: ${error.message}\n`);
    }
    close();
  });
  socket.on('error', close);
}

/**
 * Whether a CONNECT may reach its port. A lease port takes any port of an IP address its policy names, as it takes plain
 * http to that address (the serve container of a render, whose WebSocket is a CONNECT). Every other target takes only the
 * ports the proxy is given, 443 when none are.
 */
function portOpen(options, policy, target) {
  if (options.lease && net.isIP(target.host) && allowed(policy, target.host)) {
    return true;
  }
  return (options.ports ?? [443]).includes(target.port);
}

/**
 * A font file of the lease, answered from its copy; a copy that is gone is a 404. A browser loads a font in CORS mode,
 * so a request that names an origin (a page of another host, or a blank page's `null`) gets that origin allowed.
 */
function answerFont(req, res, font) {
  try {
    const bytes = readFileSync(font.path);
    const origin = req.headers.origin;
    const cors = origin
      ? { 'access-control-allow-origin': origin, 'access-control-allow-credentials': 'true', vary: 'Origin' }
      : {};
    res.writeHead(200, { 'content-type': font.type, 'content-length': bytes.length, ...cors }).end(bytes);
  } catch {
    res.writeHead(404).end('swarmloop egress: font file gone\n');
  }
}

/**
 * The forward proxy. With `options.lease` (`{ renderAddress }`) it is the proxy of a lease port: it takes only the
 * requests that arrive on the render address, with the policy of the lease that holds its port.
 */
export function createProxyServer(options = {}) {
  const dir = options.policyDir ?? POLICY_DIR;
  const lookup = options.lookup ?? resolveName;
  const networks = options.networks ?? attachedNetworks;
  const server = http.createServer(async (req, res) => {
    const address = req.socket.remoteAddress;
    let url;
    try {
      url = new URL(req.url ?? '');
    } catch {
      res.writeHead(400).end('swarmloop egress: absolute URL expected\n');
      return;
    }
    const { policy, lease, refused } = resolvePolicy(req.headers, req.socket, dir, options.lease);
    const font = lease && url.protocol === 'http:' ? fontOf(policy, url, dir) : null;
    if (font) {
      record(dir, lease, policy, req.method, url.hostname, 'font');
      answerFont(req, res, font);
      return;
    }
    let reason = refused ?? (policy ? 'host' : NO_POLICY);
    let reached = { reason };
    if (url.protocol === 'http:' && allowed(policy, url.hostname)) {
      reached = await reach(url.hostname, lookup, networks);
      reason = reached.reason;
    }
    record(dir, lease, policy, req.method, url.hostname, reached.pinned ? 'allowed' : 'refused');
    if (!reached.pinned) {
      refuseHttp(res, address, url.hostname, reason);
      return;
    }
    forwardHttp(req, res, url, reached.pinned);
  });
  server.on('connect', async (req, socket, head) => {
    const address = socket.remoteAddress;
    const target = splitHostPort(req.url, 443);
    const { policy, lease, refused } = resolvePolicy(req.headers, socket, dir, options.lease);
    if (!target) {
      deny(socket, address, req.url, 'bad target');
      return;
    }
    if (refused) {
      deny(socket, address, target.host, refused);
      return;
    }
    if (!policy) {
      deny(socket, address, target.host, NO_POLICY);
      return;
    }
    let reached = { reason: 'host' };
    if (portOpen(options, policy, target) && allowed(policy, target.host)) {
      reached = await reach(target.host, lookup, networks);
    }
    record(dir, lease, policy, 'CONNECT', `${target.host}:${target.port}`, reached.pinned ? 'allowed' : 'refused');
    if (!reached.pinned) {
      deny(socket, address, `${target.host}:${target.port}`, reached.reason);
      return;
    }
    tunnelTo(socket, head, target, reached.pinned);
  });
  return server;
}

/** The policy's model API for this caller, or null. */
function apiFor(address, dir) {
  const policy = policyFor(address, dir);
  const api = policy?.api;
  if (!api?.upstream || !api.header || typeof api.value !== 'string') {
    log('denied', { from: address, host: 'model api', reason: policy ? 'no key' : 'no policy' });
    return null;
  }
  return api;
}

/** The upstream URL and the headers with the real key in place of whatever the CLI sent. */
function upstreamRequest(api, req, headers) {
  const base = new URL(api.upstream);
  const target = new URL(`${base.pathname.replace(/\/$/, '')}${req.url ?? '/'}`, base);
  delete headers.authorization;
  delete headers['x-api-key'];
  delete headers.host;
  headers[api.header] = api.value;
  return { target, headers, client: target.protocol === 'https:' ? https : http };
}

/** The model API with the real key. The placeholder the CLI sends never leaves this process. */
export function createApiServer(options = {}) {
  const dir = options.policyDir ?? POLICY_DIR;
  const server = http.createServer((req, res) => {
    const api = apiFor(req.socket.remoteAddress, dir);
    if (!api) {
      res.writeHead(403, { 'content-type': 'text/plain' }).end('swarmloop egress: no model key for this container\n');
      return;
    }
    const { target, headers, client } = upstreamRequest(api, req, forwardHeaders(req.headers));
    const upstream = client.request(target, { method: req.method, headers }, (answer) => {
      res.writeHead(answer.statusCode ?? 502, forwardHeaders(answer.headers));
      answer.pipe(res);
    });
    upstream.on('error', (error) => {
      if (res.headersSent) {
        res.destroy();
      } else {
        res.writeHead(502).end(`swarmloop egress: ${error.message}\n`);
      }
    });
    req.on('aborted', () => upstream.destroy());
    req.pipe(upstream);
  });
  // A WebSocket to the model API, such as the Responses stream of Codex: same key swap, then raw bytes both ways.
  server.on('upgrade', (req, socket, head) => {
    const api = apiFor(req.socket.remoteAddress, dir);
    if (!api) {
      socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
      return;
    }
    const kept = { ...req.headers };
    for (const name of [
      'proxy-authorization',
      'proxy-connection',
      'keep-alive',
      'te',
      'trailer',
      'transfer-encoding',
    ]) {
      delete kept[name];
    }
    const { target, headers, client } = upstreamRequest(api, req, kept);
    const upstream = client.request(target, { method: req.method, headers });
    upstream.on('upgrade', (answer, upSocket, upHead) => {
      const lines = [`HTTP/1.1 ${answer.statusCode} ${answer.statusMessage}`];
      for (let at = 0; at < answer.rawHeaders.length; at += 2) {
        lines.push(`${answer.rawHeaders[at]}: ${answer.rawHeaders[at + 1]}`);
      }
      socket.write(`${lines.join('\r\n')}\r\n\r\n`);
      if (upHead?.length) {
        socket.write(upHead);
      }
      if (head?.length) {
        upSocket.write(head);
      }
      upSocket.pipe(socket);
      socket.pipe(upSocket);
      const close = () => {
        upSocket.destroy();
        socket.destroy();
      };
      upSocket.on('error', close);
      socket.on('error', close);
    });
    upstream.on('response', (answer) => {
      socket.end(`HTTP/1.1 ${answer.statusCode} ${answer.statusMessage}\r\n\r\n`);
      answer.resume();
    });
    upstream.on('error', () => socket.destroy());
    upstream.end();
  });
  return server;
}

/** The ports of a `first-last` range, such as the lease ports the server names; none when it is not set. */
export function leasePortsFrom(text) {
  const match = /^(\d+)-(\d+)$/.exec(String(text ?? ''));
  if (!match) {
    return [];
  }
  const [first, last] = [Number(match[1]), Number(match[2])];
  return Array.from({ length: Math.max(last - first + 1, 0) }, (_, at) => first + at);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  createProxyServer().listen(PROXY_PORT, '0.0.0.0', () => log('listening', { port: PROXY_PORT }));
  createApiServer().listen(API_PORT, '0.0.0.0', () => log('listening', { port: API_PORT }));
  createDoorServer().listen(CDP_DOOR_PORT, '0.0.0.0', () => log('listening', { port: CDP_DOOR_PORT }));
  createDoorServer({ prefix: 'call-' }).listen(SERVICE_DOOR_PORT, '0.0.0.0', () =>
    log('listening', { port: SERVICE_DOOR_PORT }),
  );
  const lease = { renderAddress: process.env.EGRESS_RENDER_ADDRESS };
  for (const port of leasePortsFrom(process.env.EGRESS_LEASE_PORTS)) {
    createProxyServer({ lease }).listen(port, '0.0.0.0', () => log('listening', { port }));
  }
}
