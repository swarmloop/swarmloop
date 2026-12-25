import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createDoorServer } from './door.mjs';
import { allowed, policyFor } from './policies.mjs';
import { attachedNetworks, createApiServer, createProxyServer, leasePortsFrom, pinnedLookup } from './proxy.mjs';

function policies(policy) {
  const dir = mkdtempSync(join(tmpdir(), 'egress-policies-'));
  if (policy) {
    writeFileSync(join(dir, '127.0.0.1.json'), JSON.stringify(policy));
  }
  return dir;
}

function listen(server) {
  return new Promise((done) => server.listen(0, '127.0.0.1', () => done(server.address().port)));
}

function echoServer() {
  return net.createServer((socket) => socket.pipe(socket));
}

/** Opens a CONNECT tunnel and sends one line through it. Resolves with the status line and what came back. */
function tunnel(proxyPort, target) {
  return new Promise((done, fail) => {
    const socket = net.connect(proxyPort, '127.0.0.1', () =>
      socket.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`),
    );
    let data = '';
    socket.on('data', (chunk) => {
      data += chunk.toString();
      if (data.includes('\r\n\r\n') && data.startsWith('HTTP/1.1 200') && !data.includes('ping')) {
        socket.write('ping\n');
      }
      if (data.includes('ping') || data.startsWith('HTTP/1.1 403')) {
        socket.end();
      }
    });
    socket.on('close', () => done({ status: data.split('\r\n')[0], data }));
    socket.on('error', fail);
  });
}

test('a host is matched exactly or by a wildcard for its domain', () => {
  const policy = { hosts: ['api.anthropic.com', '*.cursor.sh'] };
  assert.equal(allowed(policy, 'api.anthropic.com'), true);
  assert.equal(allowed(policy, 'API.Anthropic.com.'), true);
  assert.equal(allowed(policy, 'evil-api.anthropic.com'), false);
  assert.equal(allowed(policy, 'api2.cursor.sh'), true);
  assert.equal(allowed(policy, 'cursor.sh'), true);
  assert.equal(allowed(policy, 'cursor.sh.evil.com'), false);
  assert.equal(allowed(null, 'api.anthropic.com'), false);
});

test('a policy is read for the caller address and ignored once it has expired', () => {
  const dir = policies({ hosts: ['a'], expires: 2000 });
  assert.deepEqual(policyFor('::ffff:127.0.0.1', dir, 1000)?.hosts, ['a']);
  assert.equal(policyFor('127.0.0.1', dir, 3000), null);
  assert.equal(policyFor('10.0.0.9', dir, 1000), null);
  assert.equal(policyFor('../../etc/passwd', dir, 1000), null);
});

test('CONNECT reaches an allowed host and is refused for any other', async () => {
  const echo = echoServer();
  const echoPort = await listen(echo);
  const proxy = createProxyServer({ policyDir: policies({ hosts: ['localhost'] }), ports: [echoPort] });
  const proxyPort = await listen(proxy);
  try {
    const ok = await tunnel(proxyPort, `localhost:${echoPort}`);
    assert.match(ok.status, /^HTTP\/1.1 200/);
    assert.match(ok.data, /ping/);
    const host = await tunnel(proxyPort, `example.com:${echoPort}`);
    assert.match(host.status, /^HTTP\/1.1 403/);
    const port = await tunnel(proxyPort, 'localhost:22');
    assert.match(port.status, /^HTTP\/1.1 403/);
  } finally {
    proxy.close();
    echo.close();
  }
});

test('a container without a policy gets nowhere', async () => {
  const proxy = createProxyServer({ policyDir: policies(null) });
  const proxyPort = await listen(proxy);
  try {
    assert.match((await tunnel(proxyPort, 'api.anthropic.com:443')).status, /^HTTP\/1.1 403/);
  } finally {
    proxy.close();
  }
});

const RENDER_ADDRESS = '127.0.0.2';

/**
 * A proxy of lease ports on every address, with the render address 127.0.0.2, and the policy of the lease that holds
 * its port. Without a policy the port holds no lease.
 */
async function leaseProxy(policy, options = {}) {
  const dir = policies(null);
  const proxy = createProxyServer({ policyDir: dir, lease: { renderAddress: RENDER_ADDRESS }, ...options });
  const port = await new Promise((done) => proxy.listen(0, '0.0.0.0', () => done(proxy.address().port)));
  if (policy) {
    const body = { hosts: ['localhost'], run: 'run-7', id: 'lease-1', expires: Date.now() + 60_000, ...policy };
    writeFileSync(join(dir, `port-${port}.json`), JSON.stringify(body));
  }
  const logFile = join(dir, `port-${port}.log`);
  return {
    proxy,
    port,
    dir,
    logFile,
    lines: () =>
      readFileSync(logFile, 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line)),
  };
}

function plainGet(proxyPort, url, { host = '127.0.0.1', authorization } = {}) {
  const headers = authorization ? { 'proxy-authorization': authorization } : {};
  return new Promise((done) =>
    http.get({ host, port: proxyPort, path: url, headers, agent: false }, (res) => {
      let text = '';
      res.on('data', (chunk) => (text += chunk));
      res.on('end', () => done({ status: res.statusCode, text }));
    }),
  );
}

function tunnelWith(proxyPort, target, { host = '127.0.0.1', authorization } = {}) {
  const extra = authorization ? `Proxy-Authorization: ${authorization}\r\n` : '';
  return new Promise((done, fail) => {
    const socket = net.connect(proxyPort, host, () =>
      socket.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n${extra}\r\n`),
    );
    let data = '';
    socket.on('data', (chunk) => {
      data += chunk.toString();
      socket.end();
    });
    socket.on('close', () => done(data.split('\r\n')[0]));
    socket.on('error', fail);
  });
}

test('a lease port allows exactly its hosts over CONNECT and plain http and logs every request with the run', async () => {
  const echo = echoServer();
  const echoPort = await listen(echo);
  const site = http.createServer((_req, res) => res.end('hello'));
  const sitePort = await listen(site);
  const lease = await leaseProxy({}, { ports: [echoPort] });
  const on = { host: RENDER_ADDRESS };
  try {
    assert.match(await tunnelWith(lease.port, `localhost:${echoPort}`, on), /^HTTP\/1.1 200/);
    assert.match(await tunnelWith(lease.port, `example.com:${echoPort}`, on), /^HTTP\/1.1 403/);
    assert.match(await tunnelWith(lease.port, `swarmloop-server:${echoPort}`, on), /^HTTP\/1.1 403/);
    assert.deepEqual(await plainGet(lease.port, `http://localhost:${sitePort}/`, on), { status: 200, text: 'hello' });
    assert.equal((await plainGet(lease.port, `http://example.com:${sitePort}/`, on)).status, 403);
    assert.deepEqual([...new Set(lease.lines().map((line) => line.leaseId))], ['lease-1']);
    assert.deepEqual(
      lease.lines().map((line) => [line.method, line.host, line.verdict, line.run]),
      [
        ['CONNECT', `localhost:${echoPort}`, 'allowed', 'run-7'],
        ['CONNECT', `example.com:${echoPort}`, 'refused', 'run-7'],
        ['CONNECT', `swarmloop-server:${echoPort}`, 'refused', 'run-7'],
        ['GET', 'localhost', 'allowed', 'run-7'],
        ['GET', 'example.com', 'refused', 'run-7'],
      ],
    );
  } finally {
    lease.proxy.close();
    echo.close();
    site.close();
  }
});

test('a lease port takes a CONNECT to an address its policy names on any port, and a host name on 443 only', async () => {
  const echo = echoServer();
  const echoPort = await listen(echo);
  const lease = await leaseProxy({ hosts: ['127.0.0.1', 'localhost'] });
  const plain = createProxyServer({ policyDir: policies({ hosts: ['127.0.0.1', 'localhost'] }) });
  const plainPort = await listen(plain);
  const on = { host: RENDER_ADDRESS };
  try {
    assert.match(await tunnelWith(lease.port, `127.0.0.1:${echoPort}`, on), /^HTTP\/1.1 200/);
    assert.match(await tunnelWith(lease.port, `localhost:${echoPort}`, on), /^HTTP\/1.1 403/);
    assert.match(await tunnelWith(lease.port, `127.0.0.9:${echoPort}`, on), /^HTTP\/1.1 403/);
    // The sandbox proxy has no lease, so the same address on another port stays refused there.
    assert.match(await tunnelWith(plainPort, `127.0.0.1:${echoPort}`), /^HTTP\/1.1 403/);
    assert.deepEqual(
      lease.lines().map((line) => [line.method, line.host, line.verdict, line.run]),
      [
        ['CONNECT', `127.0.0.1:${echoPort}`, 'allowed', 'run-7'],
        ['CONNECT', `localhost:${echoPort}`, 'refused', 'run-7'],
        ['CONNECT', `127.0.0.9:${echoPort}`, 'refused', 'run-7'],
      ],
    );
  } finally {
    lease.proxy.close();
    plain.close();
    echo.close();
  }
});

/** One plain http request through a lease port, with the type of the answer. */
function plainGetTyped(proxyPort, url, headers = {}) {
  return new Promise((done) =>
    http.get({ host: RENDER_ADDRESS, port: proxyPort, path: url, headers, agent: false }, (res) => {
      let text = '';
      res.on('data', (chunk) => (text += chunk));
      res.on('end', () =>
        done({
          status: res.statusCode,
          text,
          type: res.headers['content-type'],
          cors: res.headers['access-control-allow-origin'],
        }),
      );
    }),
  );
}

test('answers a request for a repository font file from that file, and leaves other requests alone', async () => {
  const upstream = http.createServer((_req, res) => res.end('upstream'));
  const upstreamPort = await listen(upstream);
  const fonts = [{ name: 'IBM Plex Sans.woff2', file: 'copy-of-sans' }];
  const leased = await leaseProxy({ hosts: ['localhost', 'app.example'], fonts }, { ports: [] });
  const other = await leaseProxy({ hosts: ['localhost'] }, { ports: [] });
  writeFileSync(join(leased.dir, 'copy-of-sans'), 'font bytes');
  writeFileSync(join(other.dir, 'copy-of-sans'), 'font bytes');
  const font = 'http://app.example/assets/IBM%20Plex%20Sans.woff2';
  try {
    assert.deepEqual(await plainGetTyped(leased.port, font), {
      status: 200,
      text: 'font bytes',
      type: 'font/woff2',
      cors: undefined,
    });
    // A font is loaded in CORS mode: a request with an origin, such as a blank page's `null`, gets it allowed.
    const crossOrigin = await plainGetTyped(leased.port, font, { origin: 'null' });
    assert.deepEqual([crossOrigin.status, crossOrigin.cors], [200, 'null']);
    const forwarded = await plainGetTyped(leased.port, `http://localhost:${upstreamPort}/assets/other.woff2`);
    assert.deepEqual([forwarded.status, forwarded.text], [200, 'upstream']);
    assert.equal((await plainGetTyped(other.port, font)).status, 403);
    assert.equal((await plainGet(leased.port, font, { host: '127.0.0.1' })).status, 403);
    assert.deepEqual(
      leased.lines().map((line) => [line.method, line.host, line.verdict, line.run, line.leaseId]),
      [
        ['GET', 'app.example', 'font', 'run-7', 'lease-1'],
        ['GET', 'app.example', 'font', 'run-7', 'lease-1'],
        ['GET', 'localhost', 'allowed', 'run-7', 'lease-1'],
      ],
    );
    assert.equal(existsSync(other.logFile), true);
  } finally {
    leased.proxy.close();
    other.proxy.close();
    upstream.close();
  }
});

test('a lease port answers only on the render address, and logs nothing for any other', async () => {
  const echo = echoServer();
  const echoPort = await listen(echo);
  const site = http.createServer((_req, res) => res.end('hello'));
  const sitePort = await listen(site);
  const lease = await leaseProxy({}, { ports: [echoPort] });
  try {
    assert.match(await tunnelWith(lease.port, `localhost:${echoPort}`, { host: '127.0.0.1' }), /^HTTP\/1.1 403/);
    assert.match(await tunnelWith(lease.port, `localhost:${echoPort}`, { host: '127.0.0.3' }), /^HTTP\/1.1 403/);
    assert.equal((await plainGet(lease.port, `http://localhost:${sitePort}/`, { host: '127.0.0.1' })).status, 403);
    assert.equal(existsSync(lease.logFile), false);
  } finally {
    lease.proxy.close();
    echo.close();
    site.close();
  }
});

test('a lease port that no lease holds, or whose lease expired, is refused', async () => {
  const site = http.createServer((_req, res) => res.end('hello'));
  const sitePort = await listen(site);
  const none = await leaseProxy(null);
  const expired = await leaseProxy({ expires: Date.now() - 1 });
  const url = `http://localhost:${sitePort}/`;
  try {
    for (const lease of [none, expired]) {
      assert.equal((await plainGet(lease.port, url, { host: RENDER_ADDRESS })).status, 403);
      assert.match(await tunnelWith(lease.port, 'localhost:443', { host: RENDER_ADDRESS }), /^HTTP\/1.1 403/);
      assert.equal(existsSync(lease.logFile), false);
    }
  } finally {
    none.proxy.close();
    expired.proxy.close();
    site.close();
  }
});

test('a request that sends proxy credentials is refused, on a lease port and on an address port', async () => {
  const site = http.createServer((_req, res) => res.end('hello'));
  const sitePort = await listen(site);
  const url = `http://localhost:${sitePort}/`;
  const authorization = `Basic ${Buffer.from('lease-abc:secret').toString('base64')}`;
  const lease = await leaseProxy({});
  const dir = policies({ hosts: ['localhost'] });
  const address = createProxyServer({ policyDir: dir });
  const addressPort = await listen(address);
  try {
    assert.equal((await plainGet(lease.port, url, { host: RENDER_ADDRESS })).status, 200);
    assert.equal((await plainGet(lease.port, url, { host: RENDER_ADDRESS, authorization })).status, 403);
    assert.match(
      await tunnelWith(lease.port, 'localhost:443', { host: RENDER_ADDRESS, authorization }),
      /^HTTP\/1.1 403/,
    );
    assert.equal((await plainGet(addressPort, url)).status, 200);
    assert.equal((await plainGet(addressPort, url, { authorization })).status, 403);
    assert.match(await tunnelWith(addressPort, 'localhost:443', { authorization }), /^HTTP\/1.1 403/);
  } finally {
    lease.proxy.close();
    address.close();
    site.close();
  }
});

test('a request with no policy is refused with 403 and is not asked for credentials', async () => {
  const proxy = createProxyServer({ policyDir: policies(null) });
  const proxyPort = await listen(proxy);
  try {
    const answer = await new Promise((done) =>
      http.get({ host: '127.0.0.1', port: proxyPort, path: 'http://localhost:80/' }, (res) => {
        res.resume();
        done({ status: res.statusCode, challenge: res.headers['proxy-authenticate'] });
      }),
    );
    assert.deepEqual(answer, { status: 403, challenge: undefined });
  } finally {
    proxy.close();
  }
});

test('lease ports are read from a first-last range, and none when unset', () => {
  assert.deepEqual(leasePortsFrom('3200-3203'), [3200, 3201, 3202, 3203]);
  assert.equal(leasePortsFrom('3200-3231').length, 32);
  assert.deepEqual(leasePortsFrom(undefined), []);
  assert.deepEqual(leasePortsFrom('3200'), []);
});

test('the model API gets the real key, never the placeholder, and the answer streams back', async () => {
  const seen = [];
  const upstream = http.createServer((req, res) => {
    seen.push({ url: req.url, key: req.headers['x-api-key'], auth: req.headers.authorization, host: req.headers.host });
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write('data: one\n\n');
    setTimeout(() => res.end('data: two\n\n'), 20);
  });
  const upstreamPort = await listen(upstream);
  const api = createApiServer({
    policyDir: policies({
      hosts: [],
      api: { upstream: `http://127.0.0.1:${upstreamPort}`, header: 'x-api-key', value: 'sk-real' },
    }),
  });
  const apiPort = await listen(api);
  try {
    const body = await new Promise((done, fail) => {
      const req = http.request(
        {
          port: apiPort,
          host: '127.0.0.1',
          path: '/v1/messages',
          method: 'POST',
          headers: { 'x-api-key': 'sk-placeholder', authorization: 'Bearer nope' },
        },
        (res) => {
          let text = '';
          res.on('data', (chunk) => (text += chunk));
          res.on('end', () => done({ status: res.statusCode, text }));
        },
      );
      req.on('error', fail);
      req.end('{}');
    });
    assert.equal(body.status, 200);
    assert.equal(body.text, 'data: one\n\ndata: two\n\n');
    assert.deepEqual(seen, [
      { url: '/v1/messages', key: 'sk-real', auth: undefined, host: `127.0.0.1:${upstreamPort}` },
    ]);
  } finally {
    api.close();
    upstream.close();
  }
});

test('the model API refuses a container that has no key in its policy', async () => {
  const api = createApiServer({ policyDir: policies({ hosts: ['registry.npmjs.org'] }) });
  const apiPort = await listen(api);
  try {
    const status = await new Promise((done) =>
      http.get({ port: apiPort, host: '127.0.0.1', path: '/v1/messages' }, (res) => done(res.statusCode)),
    );
    assert.equal(status, 403);
  } finally {
    api.close();
  }
});

test('a plain http request goes through only to an allowed host', async () => {
  const site = http.createServer((_req, res) => res.end('hello'));
  const sitePort = await listen(site);
  const proxy = createProxyServer({ policyDir: policies({ hosts: ['localhost'] }) });
  const proxyPort = await listen(proxy);
  const get = (url) =>
    new Promise((done) =>
      http.get({ host: '127.0.0.1', port: proxyPort, path: url }, (res) => {
        let text = '';
        res.on('data', (chunk) => (text += chunk));
        res.on('end', () => done({ status: res.statusCode, text }));
      }),
    );
  try {
    assert.deepEqual(await get(`http://localhost:${sitePort}/`), { status: 200, text: 'hello' });
    assert.equal((await get(`http://example.com:${sitePort}/`)).status, 403);
  } finally {
    proxy.close();
    site.close();
  }
});

test('a WebSocket upgrade to the model API carries the real key and then raw bytes', async () => {
  const seen = [];
  const upstream = http.createServer();
  upstream.on('upgrade', (req, socket) => {
    seen.push(req.headers.authorization);
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n');
    socket.pipe(socket);
  });
  const upstreamPort = await listen(upstream);
  const api = createApiServer({
    policyDir: policies({
      hosts: [],
      api: { upstream: `http://127.0.0.1:${upstreamPort}`, header: 'authorization', value: 'Bearer sk-real' },
    }),
  });
  const apiPort = await listen(api);
  try {
    const echoed = await new Promise((done, fail) => {
      const req = http.request({
        port: apiPort,
        host: '127.0.0.1',
        path: '/v1/responses',
        headers: { connection: 'Upgrade', upgrade: 'websocket', authorization: 'Bearer sk-placeholder' },
      });
      req.on('upgrade', (res, socket) => {
        assert.equal(res.statusCode, 101);
        socket.write('frame');
        socket.once('data', (chunk) => {
          socket.destroy();
          done(chunk.toString());
        });
      });
      req.on('error', fail);
      req.end();
    });
    assert.equal(echoed, 'frame');
    assert.deepEqual(seen, ['Bearer sk-real']);
  } finally {
    api.close();
    upstream.close();
  }
});

/** A door on every loopback address, and a browser stand-in that answers requests and upgrades with what it saw. */
async function doorFixture(files, options = {}) {
  const dir = policies(null);
  const seen = [];
  const browser = http.createServer((req, res) => {
    seen.push({ url: req.url, host: req.headers.host, custom: req.headers['x-custom'] });
    res.end('browser');
  });
  browser.on('upgrade', (req, socket) => {
    seen.push({ url: req.url, host: req.headers.host, custom: req.headers['x-custom'] });
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n');
    socket.pipe(socket);
  });
  const browserPort = await listen(browser);
  for (const [address, door] of Object.entries(files)) {
    const body = typeof door === 'function' ? door(browserPort) : door;
    writeFileSync(join(dir, `${address}.json`), JSON.stringify(body));
  }
  const door = createDoorServer({ policyDir: dir, prefix: options.prefix });
  await new Promise((done) => door.listen(0, '0.0.0.0', done));
  return {
    seen,
    port: door.address().port,
    close: () => {
      door.close();
      browser.close();
    },
  };
}

const open = () => (browserPort) => ({ target: `127.0.0.1:${browserPort}`, expiresAt: Date.now() + 60_000 });

function doorGet(port, address, path = '/json/version') {
  return new Promise((done, fail) => {
    http
      .get({ host: address, port, path, headers: { 'x-custom': 'kept' }, agent: false }, (res) => {
        let text = '';
        res.on('data', (chunk) => (text += chunk));
        res.on('end', () => done({ status: res.statusCode, text }));
      })
      .on('error', fail);
  });
}

function doorUpgrade(port, address) {
  return new Promise((done, fail) => {
    const req = http.request({
      host: address,
      port,
      path: '/devtools/browser/abc',
      headers: { connection: 'Upgrade', upgrade: 'websocket', 'x-custom': 'kept' },
      agent: false,
    });
    req.on('upgrade', (res, socket) => {
      socket.write('frame');
      socket.once('data', (chunk) => {
        socket.destroy();
        done({ status: res.statusCode, echoed: chunk.toString() });
      });
    });
    req.on('response', (res) => {
      res.resume();
      done({ status: res.statusCode });
    });
    req.on('error', fail);
    req.end();
  });
}

test('a request and an upgrade on the address of a door reach its target unchanged', async () => {
  const fixture = await doorFixture({ 'cdp-127.0.0.1': open() });
  try {
    assert.deepEqual(await doorGet(fixture.port, '127.0.0.1'), { status: 200, text: 'browser' });
    assert.deepEqual(await doorUpgrade(fixture.port, '127.0.0.1'), { status: 101, echoed: 'frame' });
    assert.deepEqual(
      fixture.seen.map((item) => [item.url, item.host, item.custom]),
      [
        ['/json/version', `127.0.0.1:${fixture.port}`, 'kept'],
        ['/devtools/browser/abc', `127.0.0.1:${fixture.port}`, 'kept'],
      ],
    );
  } finally {
    fixture.close();
  }
});

test('a door refuses another local address, a missing or expired file and a lease name', async () => {
  const fixture = await doorFixture({
    'cdp-127.0.0.1': open(),
    'cdp-127.0.0.3': (browserPort) => ({ target: `127.0.0.1:${browserPort}`, expiresAt: Date.now() - 1 }),
    'lease-x': (browserPort) => ({ target: `127.0.0.1:${browserPort}`, expiresAt: Date.now() + 60_000 }),
  });
  try {
    assert.equal((await doorGet(fixture.port, '127.0.0.2')).status, 403);
    assert.equal((await doorUpgrade(fixture.port, '127.0.0.2')).status, 403);
    assert.equal((await doorGet(fixture.port, '127.0.0.3')).status, 403);
    assert.equal((await doorGet(fixture.port, '127.0.0.4')).status, 403);
    assert.deepEqual(fixture.seen, []);
  } finally {
    fixture.close();
  }
});

test('a call door forwards a request at its address to the target of its call- file', async () => {
  const fixture = await doorFixture({ 'call-127.0.0.1': open() }, { prefix: 'call-' });
  try {
    assert.deepEqual(await doorGet(fixture.port, '127.0.0.1'), { status: 200, text: 'browser' });
    assert.deepEqual(
      fixture.seen.map((item) => [item.url, item.host, item.custom]),
      [['/json/version', `127.0.0.1:${fixture.port}`, 'kept']],
    );
  } finally {
    fixture.close();
  }
});

test('a call door refuses another address, a cdp- file and an expired file', async () => {
  const fixture = await doorFixture(
    {
      'call-127.0.0.1': open(),
      'cdp-127.0.0.3': open(),
      'call-127.0.0.4': (browserPort) => ({ target: `127.0.0.1:${browserPort}`, expiresAt: Date.now() - 1 }),
    },
    { prefix: 'call-' },
  );
  try {
    assert.equal((await doorGet(fixture.port, '127.0.0.2')).status, 403);
    assert.equal((await doorGet(fixture.port, '127.0.0.3')).status, 403);
    assert.equal((await doorGet(fixture.port, '127.0.0.4')).status, 403);
    assert.deepEqual(fixture.seen, []);
  } finally {
    fixture.close();
  }
});

test('the CDP door does not read a call- file', async () => {
  const fixture = await doorFixture({ 'call-127.0.0.1': open() });
  try {
    assert.equal((await doorGet(fixture.port, '127.0.0.1')).status, 403);
    assert.deepEqual(fixture.seen, []);
  } finally {
    fixture.close();
  }
});

/** A lookup that answers from a table, so a test names where a host "resolves" with no DNS. */
/** The networks of a proxy on the sandbox network, the render network and one check network, as its interfaces show them. */
const attached = () =>
  attachedNetworks({
    lo: [{ address: '127.0.0.1', cidr: '127.0.0.1/8', family: 'IPv4', internal: true }],
    sandbox: [{ address: '198.18.0.2', cidr: '198.18.0.2/16', family: 'IPv4', internal: false }],
    render: [{ address: '198.19.0.2', cidr: '198.19.0.2/24', family: 'IPv4', internal: false }],
    check: [{ address: '172.20.0.3', cidr: '172.20.0.3/16', family: 'IPv4', internal: false }],
  });

const resolvesTo = (table) => async (name) => [{ address: table[name] ?? '127.0.0.1', family: 4 }];

test('a lease host that resolves into the sandbox or render network is refused, except an address the lease names', async () => {
  const echo = echoServer();
  const echoPort = await listen(echo);
  const lease = await leaseProxy(
    { hosts: ['server', 'renderer', 'agent', 'other-run', 'localhost', '198.19.0.9'] },
    {
      ports: [echoPort],
      networks: attached,
      lookup: resolvesTo({
        server: '198.19.0.4',
        renderer: '::ffff:198.19.0.3',
        agent: '198.18.5.7',
        'other-run': '172.20.0.9',
        '198.19.0.9': '198.19.0.9',
      }),
    },
  );
  const on = { host: RENDER_ADDRESS };
  try {
    assert.match(await tunnelWith(lease.port, `server:${echoPort}`, on), /^HTTP\/1.1 403/);
    assert.match(await tunnelWith(lease.port, `renderer:${echoPort}`, on), /^HTTP\/1.1 403/);
    assert.match(await tunnelWith(lease.port, `agent:${echoPort}`, on), /^HTTP\/1.1 403/);
    assert.match(await tunnelWith(lease.port, `other-run:${echoPort}`, on), /^HTTP\/1.1 403/);
    assert.equal((await plainGet(lease.port, 'http://server:3920/health', on)).status, 403);
    assert.match(await tunnelWith(lease.port, `localhost:${echoPort}`, on), /^HTTP\/1.1 200/);
    assert.deepEqual(
      lease.lines().map((line) => [line.host, line.verdict]),
      [
        [`server:${echoPort}`, 'refused'],
        [`renderer:${echoPort}`, 'refused'],
        [`agent:${echoPort}`, 'refused'],
        [`other-run:${echoPort}`, 'refused'],
        ['server', 'refused'],
        [`localhost:${echoPort}`, 'allowed'],
      ],
    );
  } finally {
    lease.proxy.close();
    echo.close();
  }
});

test('an address a lease names itself is reached, and a name that does not resolve is a bad gateway', async () => {
  const site = http.createServer((_req, res) => res.end('served'));
  const sitePort = await listen(site);
  const failing = async (name) => {
    if (name === 'nowhere.test') {
      throw new Error('ENOTFOUND');
    }
    return [{ address: name, family: 4 }];
  };
  const lease = await leaseProxy({ hosts: ['127.0.0.1', 'nowhere.test'] }, { lookup: failing });
  const on = { host: RENDER_ADDRESS };
  try {
    assert.deepEqual(await plainGet(lease.port, `http://127.0.0.1:${sitePort}/`, on), { status: 200, text: 'served' });
    assert.equal((await plainGet(lease.port, 'http://nowhere.test/', on)).status, 502);
  } finally {
    lease.proxy.close();
    site.close();
  }
});

test('only an address that is the host itself may be on a network the proxy is attached to', async () => {
  const self = async (name) => [{ address: name, family: 4 }];
  assert.equal(typeof (await pinnedLookup('198.19.0.9', self, attached)), 'function');
  assert.equal(await pinnedLookup('server', resolvesTo({ server: '198.19.0.4' }), attached), null);
  assert.equal(await pinnedLookup('other-run', resolvesTo({ 'other-run': '172.20.0.9' }), attached), null);
  assert.equal(await pinnedLookup('v6', resolvesTo({ v6: '::ffff:172.20.0.9' }), attached), null);
  assert.equal(await pinnedLookup('198.19.0.9', resolvesTo({ '198.19.0.9': '198.18.1.1' }), attached), null);
  assert.notEqual(await pinnedLookup('example.com', resolvesTo({ 'example.com': '93.184.216.34' }), attached), null);
});

test('the networks come from the interfaces of the proxy, and loopback is not one', () => {
  const subnets = attached();
  assert.equal(subnets.check('172.20.200.1', 'ipv4'), true);
  assert.equal(subnets.check('172.21.0.1', 'ipv4'), false);
  assert.equal(subnets.check('127.0.0.2', 'ipv4'), false);
});
