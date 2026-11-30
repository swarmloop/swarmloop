// Runs Chromium and exposes its DevTools endpoint on every address.
// Chromium in the new headless mode listens for DevTools on 127.0.0.1 only and ignores --remote-debugging-address,
// so Chromium listens on the loopback port below and this process forwards 0.0.0.0:9222 to it.
// The container ends when Chromium ends.
import { spawn } from 'node:child_process';
import { connect, createServer } from 'node:net';

const [chromium] = process.argv.slice(2);
const inner = 9223;
const outer = 9222;

const browser = spawn(
  chromium,
  [
    '--headless=new',
    '--no-sandbox',
    '--disable-dev-shm-usage',
    `--remote-debugging-port=${inner}`,
    `--proxy-server=${process.env.RENDERER_PROXY}`,
    '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
  ],
  { stdio: 'inherit' },
);
browser.on('exit', (code) => process.exit(code ?? 1));

createServer((client) => {
  const upstream = connect(inner, '127.0.0.1');
  client.pipe(upstream).pipe(client);
  client.on('error', () => upstream.destroy());
  upstream.on('error', () => client.destroy());
}).listen(outer, '0.0.0.0');
