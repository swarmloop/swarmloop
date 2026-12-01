import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createDoorServer } from './door.mjs';
import { allowed, policyFor } from './policies.mjs';
import { attachedNetworks, createApiServer, createProxyServer, pinnedLookup } from './proxy.mjs';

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
      if (data.includes('ping') || data.startsWith('HTTP/1.1 403') || data.startsWith('HTTP/1.1 407')) {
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
    // 407, so that a client that holds proxy credentials sends them; still a refusal.
    assert.match((await tunnel(proxyPort, 'api.anthropic.com:443')).status, /^HTTP\/1.1 407/);
  } finally {
    proxy.close();
  }
});

const basic = (name, password) => `Basic ${Buffer.from(`${name}:${password}`).toString('base64')}`;

function credentialDir(overrides = {}) {
  const dir = policies(null);
  writeFileSync(
    join(dir, 'lease-abc.json'),
    JSON.stringify({
      hosts: ['localhost'],
      run: 'run-7',
      password: 'secret',
      expires: Date.now() + 60_000,
      ...overrides,
    }),
  );
  return dir;
}

function plainGet(proxyPort, url, authorization) {
  const headers = authorization ? { 'proxy-authorization': authorization } : {};
  return new Promise((done) =>
    http.get({ host: '127.0.0.1', port: proxyPort, path: url, headers }, (res) => {
      let text = '';
      res.on('data', (chunk) => (text += chunk));
      res.on('end', () => done({ status: res.statusCode, text }));
    }),
  );
}

function tunnelWith(proxyPort, target, authorization) {
  return new Promise((done, fail) => {
    const socket = net.connect(proxyPort, '127.0.0.1', () =>
      socket.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\nProxy-Authorization: ${authorization}\r\n\r\n`),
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

test('a credential lease allows exactly its hosts over CONNECT and plain http and logs every request', async () => {
  const echo = echoServer();
  const echoPort = await listen(echo);
  const site = http.createServer((_req, res) => res.end('hello'));
  const sitePort = await listen(site);
  const dir = credentialDir();
  const proxy = createProxyServer({ policyDir: dir, ports: [echoPort] });
  const proxyPort = await listen(proxy);
  const auth = basic('lease-abc', 'secret');
  try {
    assert.match(await tunnelWith(proxyPort, `localhost:${echoPort}`, auth), /^HTTP\/1.1 200/);
    assert.match(await tunnelWith(proxyPort, `example.com:${echoPort}`, auth), /^HTTP\/1.1 403/);
    assert.match(await tunnelWith(proxyPort, `swarmloop-server:${echoPort}`, auth), /^HTTP\/1.1 403/);
    assert.deepEqual(await plainGet(proxyPort, `http://localhost:${sitePort}/`, auth), { status: 200, text: 'hello' });
    assert.equal((await plainGet(proxyPort, `http://example.com:${sitePort}/`, auth)).status, 403);
    const lines = readFileSync(join(dir, 'lease-abc.log'), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    assert.deepEqual(
      lines.map((line) => [line.method, line.host, line.verdict, line.run]),
      [
        ['CONNECT', `localhost:${echoPort}`, 'allowed', 'run-7'],
        ['CONNECT', `example.com:${echoPort}`, 'refused', 'run-7'],
        ['CONNECT', `swarmloop-server:${echoPort}`, 'refused', 'run-7'],
        ['GET', 'localhost', 'allowed', 'run-7'],
        ['GET', 'example.com', 'refused', 'run-7'],
      ],
    );
    assert.equal(readFileSync(join(dir, 'lease-abc.log'), 'utf8').includes('secret'), false);
  } finally {
    proxy.close();
    echo.close();
    site.close();
  }
});

test('a request with no, wrong or expired credentials is refused and never falls back to the address policy', async () => {
  const site = http.createServer((_req, res) => res.end('hello'));
  const sitePort = await listen(site);
  const dir = credentialDir();
  writeFileSync(join(dir, '127.0.0.1.json'), JSON.stringify({ hosts: ['localhost'] }));
  writeFileSync(
    join(dir, 'lease-old.json'),
    JSON.stringify({ hosts: ['localhost'], run: 'r', password: 'secret', expires: Date.now() - 1 }),
  );
  const proxy = createProxyServer({ policyDir: dir });
  const proxyPort = await listen(proxy);
  const url = `http://localhost:${sitePort}/`;
  try {
    assert.equal((await plainGet(proxyPort, url)).status, 200);
    assert.equal((await plainGet(proxyPort, url, basic('lease-abc', 'wrong'))).status, 403);
    assert.equal((await plainGet(proxyPort, url, basic('lease-none', 'secret'))).status, 403);
    assert.equal((await plainGet(proxyPort, url, basic('../lease-abc', 'secret'))).status, 403);
    assert.equal((await plainGet(proxyPort, url, basic('lease-old', 'secret'))).status, 403);
    assert.match(await tunnelWith(proxyPort, 'localhost:443', basic('lease-abc', 'wrong')), /^HTTP\/1.1 403/);
  } finally {
    proxy.close();
    site.close();
  }
});

test('a request with neither credentials nor an address policy is asked for credentials', async () => {
  const proxy = createProxyServer({ policyDir: policies(null) });
  const proxyPort = await listen(proxy);
  try {
    assert.equal((await plainGet(proxyPort, 'http://localhost:80/')).status, 407);
  } finally {
    proxy.close();
  }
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
async function doorFixture(files) {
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
  const door = createDoorServer({ policyDir: dir });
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
  const dir = credentialDir({ hosts: ['server', 'renderer', 'agent', 'other-run', 'localhost', '198.19.0.9'] });
  const proxy = createProxyServer({
    policyDir: dir,
    ports: [echoPort],
    networks: attached,
    lookup: resolvesTo({
      server: '198.19.0.4',
      renderer: '::ffff:198.19.0.3',
      agent: '198.18.5.7',
      'other-run': '172.20.0.9',
      '198.19.0.9': '198.19.0.9',
    }),
  });
  const proxyPort = await listen(proxy);
  const auth = basic('lease-abc', 'secret');
  try {
    assert.match(await tunnelWith(proxyPort, `server:${echoPort}`, auth), /^HTTP\/1.1 403/);
    assert.match(await tunnelWith(proxyPort, `renderer:${echoPort}`, auth), /^HTTP\/1.1 403/);
    assert.match(await tunnelWith(proxyPort, `agent:${echoPort}`, auth), /^HTTP\/1.1 403/);
    assert.match(await tunnelWith(proxyPort, `other-run:${echoPort}`, auth), /^HTTP\/1.1 403/);
    assert.equal((await plainGet(proxyPort, 'http://server:3920/health', auth)).status, 403);
    assert.match(await tunnelWith(proxyPort, `localhost:${echoPort}`, auth), /^HTTP\/1.1 200/);
    const lines = readFileSync(join(dir, 'lease-abc.log'), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    assert.deepEqual(
      lines.map((line) => [line.host, line.verdict]),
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
    proxy.close();
    echo.close();
  }
});

test('an address a lease names itself is reached, and a name that does not resolve is a bad gateway', async () => {
  const site = http.createServer((_req, res) => res.end('served'));
  const sitePort = await listen(site);
  const dir = credentialDir({ hosts: ['127.0.0.1', 'nowhere.test'] });
  const failing = async (name) => {
    if (name === 'nowhere.test') {
      throw new Error('ENOTFOUND');
    }
    return [{ address: name, family: 4 }];
  };
  const proxy = createProxyServer({ policyDir: dir, lookup: failing });
  const proxyPort = await listen(proxy);
  const auth = basic('lease-abc', 'secret');
  try {
    assert.deepEqual(await plainGet(proxyPort, `http://127.0.0.1:${sitePort}/`, auth), { status: 200, text: 'served' });
    assert.equal((await plainGet(proxyPort, 'http://nowhere.test/', auth)).status, 502);
  } finally {
    proxy.close();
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
