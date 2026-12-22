import assert from 'node:assert/strict';
import { test } from 'node:test';

// The sizes the dashboard's browser tests ask for (page.browser.test.ts, run.browser.test.ts,
// runs-page.browser.test.ts and backlog.browser.test.ts): a phone as the control, and the desktop.
const sizes = [
  { name: 'phone', width: 390, height: 844 },
  { name: 'desktop', width: 1440, height: 900 },
];

// Counts the animation frames the page draws until two have passed.
const framesDrawn = `new Promise((done) => {
  let frames = 0;
  const draw = () => (++frames < 2 ? requestAnimationFrame(draw) : done(frames));
  requestAnimationFrame(draw);
})`;

// A drawing whose scene is a WebGL canvas: it is busy until its first frame clears the canvas to magenta.
const webglDrawing = `data:text/html,${encodeURIComponent(`<body style="margin:0" aria-busy="true">
<canvas id="scene" width="64" height="64"></canvas>
<script>
  const gl = document.getElementById('scene').getContext('webgl');
  window.contextCreated = gl !== null;
  requestAnimationFrame(() => {
    gl.clearColor(1, 0, 1, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    document.body.removeAttribute('aria-busy');
  });
</script>
</body>`)}`;

// Waits until no element is busy and one more frame has passed, so the frame the scene drew is on the page.
// It gives up after 300 frames, and then the test fails on its own assertion.
const settled = `new Promise((done) => {
  let frames = 0;
  const check = () => {
    if (document.querySelector('[aria-busy="true"]') === null) {
      requestAnimationFrame(() => done(true));
    } else if (++frames < 300) {
      requestAnimationFrame(check);
    } else {
      done(false);
    }
  };
  check();
})`;

/** Decodes a PNG in the page and reads the pixel at (32, 32) of it, as RGBA bytes. */
function pixelAt(base64) {
  const bytes = `Uint8Array.from(atob('${base64}'), (c) => c.charCodeAt(0))`;
  return `createImageBitmap(new Blob([${bytes}], { type: 'image/png' })).then((bitmap) => {
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext('2d');
    context.drawImage(bitmap, 0, 0);
    return Array.from(context.getImageData(32, 32, 1, 1).data);
  })`;
}

/** A browser-level DevTools connection that waits only on replies and events. */
async function connectBrowser(cdpUrl) {
  const version = await (await fetch(`${cdpUrl}/json/version`)).json();
  const socket = new WebSocket(version.webSocketDebuggerUrl);
  await new Promise((done, fail) => {
    socket.addEventListener('open', done, { once: true });
    socket.addEventListener('error', () => fail(new Error('the renderer refused the DevTools connection')), {
      once: true,
    });
  });
  let lastId = 0;
  const replies = new Map();
  const listeners = new Set();
  socket.addEventListener('message', ({ data }) => {
    const message = JSON.parse(String(data));
    if (message.id !== undefined) {
      const reply = replies.get(message.id);
      replies.delete(message.id);
      if (message.error) {
        reply.fail(new Error(`${reply.method}: ${message.error.message}`));
      } else {
        reply.done(message.result);
      }
      return;
    }
    listeners.forEach((listener) => listener(message));
  });
  return {
    send(method, params = {}, sessionId) {
      lastId += 1;
      const id = lastId;
      return new Promise((done, fail) => {
        replies.set(id, { method, done, fail });
        socket.send(JSON.stringify({ id, method, params, sessionId }));
      });
    },
    next(matches) {
      return new Promise((done) => {
        const listener = (message) => {
          if (matches(message)) {
            listeners.delete(listener);
            done(message);
          }
        };
        listeners.add(listener);
      });
    },
    close() {
      return new Promise((done) => {
        socket.addEventListener('close', done, { once: true });
        socket.close();
      });
    },
  };
}

test('a window of its own takes every size the browser tests ask for', async (t) => {
  const browser = await connectBrowser(process.env.SWARMLOOP_CDP_URL);
  const { browserContextId } = await browser.send('Target.createBrowserContext');
  try {
    await browser.send('Target.setDiscoverTargets', { discover: true });
    const { targetId: openerId } = await browser.send('Target.createTarget', { url: 'about:blank', browserContextId });
    const { sessionId: openerSession } = await browser.send('Target.attachToTarget', {
      targetId: openerId,
      flatten: true,
    });
    const popupCreated = browser.next(
      ({ method, params }) => method === 'Target.targetCreated' && params.targetInfo.openerId === openerId,
    );
    await browser.send(
      'Runtime.evaluate',
      { expression: "window.open('about:blank', '_blank', 'popup') && true", userGesture: true },
      openerSession,
    );
    const { params } = await popupCreated;
    const { targetId } = params.targetInfo;
    const { sessionId } = await browser.send('Target.attachToTarget', { targetId, flatten: true });
    const { windowId } = await browser.send('Browser.getWindowForTarget', { targetId });
    // The popup's real screen, read before any size is sent, so no emulation can stand in for it.
    const { result: real } = await browser.send(
      'Runtime.evaluate',
      { expression: '[screen.availWidth, screen.availHeight]', returnByValue: true },
      sessionId,
    );
    const [screenWidth, screenHeight] = real.value;
    for (const { name, width, height } of sizes) {
      // The two commands Playwright's setViewportSize sends, for the window and for the page.
      await Promise.all([
        browser.send('Browser.setWindowBounds', { windowId, bounds: { width, height } }),
        browser.send(
          'Emulation.setDeviceMetricsOverride',
          { width, height, deviceScaleFactor: 1, mobile: false },
          sessionId,
        ),
      ]);
      const { bounds } = await browser.send('Browser.getWindowBounds', { windowId });
      const { result } = await browser.send(
        'Runtime.evaluate',
        {
          expression: '[innerWidth, innerHeight, document.visibilityState, document.hidden]',
          returnByValue: true,
        },
        sessionId,
      );
      const [innerWidth, innerHeight, visibility, hidden] = result.value;
      const seen = `the window is ${bounds.width}x${bounds.height}, the page ${innerWidth}x${innerHeight}, the screen ${screenWidth}x${screenHeight}, the page is ${visibility}`;
      const label = `${name} ${width}x${height}`;
      t.diagnostic(`${label}: ${seen}`);
      assert.ok(
        screenWidth >= width && screenHeight >= height,
        `${label}: the screen is smaller than the size asked: ${seen}`,
      );
      assert.equal(visibility, 'visible', `${label}: the page is not visible: ${seen}`);
      assert.equal(hidden, false, `${label}: the page is hidden: ${seen}`);
      const { result: frames } = await browser.send(
        'Runtime.evaluate',
        { expression: framesDrawn, awaitPromise: true, returnByValue: true },
        sessionId,
      );
      t.diagnostic(`${label}: the page drew ${frames.value} animation frames`);
      assert.equal(frames.value, 2, `${label}: the page drew no animation frames: ${seen}`);
      assert.deepEqual([bounds.width, bounds.height], [width, height], `${label}: ${seen}`);
      assert.deepEqual([innerWidth, innerHeight], [width, height], `${label}: ${seen}`);
    }
  } finally {
    await browser.send('Target.disposeBrowserContext', { browserContextId });
    await browser.close();
  }
});

test('a WebGL scene gets a context, and the frame it draws is in the screenshot', async () => {
  const browser = await connectBrowser(process.env.SWARMLOOP_CDP_URL);
  const { browserContextId } = await browser.send('Target.createBrowserContext');
  try {
    const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank', browserContextId });
    const { sessionId } = await browser.send('Target.attachToTarget', { targetId, flatten: true });
    await browser.send('Page.enable', {}, sessionId);
    await browser.send(
      'Emulation.setDeviceMetricsOverride',
      { width: 128, height: 128, deviceScaleFactor: 1, mobile: false },
      sessionId,
    );
    // The drawing is opened after the listener is set, so its load cannot be missed.
    const loaded = browser.next(({ method, sessionId: id }) => method === 'Page.loadEventFired' && id === sessionId);
    await browser.send('Page.navigate', { url: webglDrawing }, sessionId);
    await loaded;
    const { result: drawn } = await browser.send(
      'Runtime.evaluate',
      { expression: settled, awaitPromise: true, returnByValue: true },
      sessionId,
    );
    const { result: created } = await browser.send(
      'Runtime.evaluate',
      { expression: 'window.contextCreated', returnByValue: true },
      sessionId,
    );
    assert.equal(created.value, true, 'the canvas got no WebGL context');
    assert.equal(drawn.value, true, 'the scene stayed busy: its first frame was not drawn');
    const { data } = await browser.send('Page.captureScreenshot', { format: 'png' }, sessionId);
    const { result: pixel } = await browser.send(
      'Runtime.evaluate',
      { expression: pixelAt(data), awaitPromise: true, returnByValue: true },
      sessionId,
    );
    assert.deepEqual(pixel.value, [255, 0, 255, 255], 'the frame the scene drew is not in the screenshot');
  } finally {
    await browser.send('Target.disposeBrowserContext', { browserContextId });
    await browser.close();
  }
});
