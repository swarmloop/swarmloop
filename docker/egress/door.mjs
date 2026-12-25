// A door lets a container reach one server-side target at the proxy's address on its own network. The server writes
// `<prefix><that address>.json` ({ target, expiresAt }) in the policy directory; a request or a WebSocket upgrade that
// arrives on local address X goes only to the target of `<prefix>X.json`, unchanged. Everything else is refused.
// :9222  the CDP door (prefix `cdp-`): a check reaches its browser.
// :9223  the call door (prefix `call-`): a container calls the services of its step or check.
import { readFileSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { join } from 'node:path';
import { POLICY_DIR, log } from './policies.mjs';

export const CDP_DOOR_PORT = Number(process.env.EGRESS_CDP_PORT ?? 9222);
export const SERVICE_DOOR_PORT = Number(process.env.EGRESS_SERVICE_PORT ?? 9223);

/** The target of the door at this local address, or null when there is none, it is malformed or it has expired. */
export function doorTarget(address, dir = POLICY_DIR, now = Date.now(), prefix = 'cdp-') {
  const ip = String(address ?? '').replace(/^::ffff:/, '');
  if (!/^[0-9.]+$/.test(ip) && !/^[0-9a-f:]+$/i.test(ip)) {
    return null;
  }
  try {
    const door = JSON.parse(readFileSync(join(dir, `${prefix}${ip}.json`), 'utf8'));
    const match = /^(.+):(\d+)$/.exec(String(door.target));
    if (!match || typeof door.expiresAt !== 'number' || door.expiresAt < now) {
      return null;
    }
    return { host: match[1].replace(/^\[|\]$/g, ''), port: Number(match[2]) };
  } catch {
    return null;
  }
}

function refuse(socket, address, reason, prefix) {
  const name = prefix.replace(/-$/, '');
  log('denied', { from: socket.remoteAddress, host: `${name} door ${address}`, reason });
  // An upgraded socket has no error handler of Node's own: a reset must not take the proxy down.
  socket.on('error', () => socket.destroy());
  socket.end(
    `HTTP/1.1 403 Forbidden\r\ncontent-type: text/plain\r\nconnection: close\r\n\r\nswarmloop egress: no ${name} door\n`,
  );
}

/** The request line and headers of an upgrade, as the client sent them. */
function rawRequest(req) {
  const lines = [`${req.method} ${req.url} HTTP/${req.httpVersion}`];
  for (let at = 0; at < req.rawHeaders.length; at += 2) {
    lines.push(`${req.rawHeaders[at]}: ${req.rawHeaders[at + 1]}`);
  }
  return `${lines.join('\r\n')}\r\n\r\n`;
}

export function createDoorServer(options = {}) {
  const dir = options.policyDir ?? POLICY_DIR;
  const prefix = options.prefix ?? 'cdp-';
  const server = http.createServer((req, res) => {
    const address = req.socket.localAddress;
    const target = doorTarget(address, dir, Date.now(), prefix);
    if (!target) {
      refuse(res.socket, address, 'no door', prefix);
      return;
    }
    const upstream = http.request(
      { host: target.host, port: target.port, path: req.url, method: req.method, headers: req.headers },
      (answer) => {
        res.writeHead(answer.statusCode ?? 502, answer.headers);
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
  });
  server.on('upgrade', (req, socket, head) => {
    const address = req.socket.localAddress;
    const target = doorTarget(address, dir, Date.now(), prefix);
    if (!target) {
      refuse(socket, address, 'no door', prefix);
      return;
    }
    const outbound = net.connect({ host: target.host, port: target.port }, () => {
      outbound.write(rawRequest(req));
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
    outbound.on('error', close);
    socket.on('error', close);
  });
  return server;
}
