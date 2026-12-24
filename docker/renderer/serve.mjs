// Runs Chromium and exposes its DevTools endpoint on every address.
// Chromium in the new headless mode listens for DevTools on 127.0.0.1 only and ignores --remote-debugging-address,
// so Chromium listens on the loopback port below and this process forwards 0.0.0.0:9222 to it.
// The container ends when Chromium ends.
import { spawn } from 'node:child_process';
import { connect, createServer } from 'node:net';

const [chromium] = process.argv.slice(2);
const inner = 9223;
const outer = 9222;
// Headless Chromium starts with a small default screen, and a window cannot grow past its screen.
// A client that sizes a page to a desktop size then sees the window's smaller size win over the size it set.
// One fixed screen, larger than any size a client asks for, lets every window take the size it is given.
const screen = '--screen-info={3840x2160}';

const browser = spawn(
  chromium,
  [
    '--headless=new',
    '--no-sandbox',
    // Software WebGL is opt-in since Chromium 139, and a drawing's 3D scene needs it to get a context.
    '--enable-unsafe-swiftshader',
    '--disable-dev-shm-usage',
    screen,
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
