import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from '../server.js';

test('dev server serves assets with COOP/COEP headers and blocks unsafe paths', async () => {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

  try {
    const { port } = server.address();
    const baseUrl = `http://127.0.0.1:${port}`;

    for (const [pathname, expectedType] of [
      ['/', 'text/html; charset=utf-8'],
      ['/ringbuffer.js', 'application/javascript; charset=utf-8'],
      ['/worker.js', 'application/javascript; charset=utf-8'],
      ['/blocking-worker.js', 'application/javascript; charset=utf-8'],
      ['/script.js', 'application/javascript; charset=utf-8'],
      ['/style.css', 'text/css; charset=utf-8']
    ]) {
      const res = await fetch(`${baseUrl}${pathname}`);
      assert.equal(res.status, 200, `Expected 200 for ${pathname}`);
      assert.equal(res.headers.get('cross-origin-opener-policy'), 'same-origin');
      assert.equal(res.headers.get('cross-origin-embedder-policy'), 'require-corp');
      assert.equal(res.headers.get('cross-origin-resource-policy'), 'same-origin');
      assert.equal(res.headers.get('content-type'), expectedType);
      await res.text();
    }

    for (const blockedPath of ['/../etc/passwd', '/.git/HEAD', '/server.js', '/package.json']) {
      const res = await fetch(`${baseUrl}${blockedPath}`);
      assert.equal(res.status, 404, `Expected 404 for ${blockedPath}`);
      assert.equal(res.headers.get('cross-origin-opener-policy'), 'same-origin');
      assert.equal(res.headers.get('cross-origin-embedder-policy'), 'require-corp');
    }

    const postRes = await fetch(`${baseUrl}/`, { method: 'POST' });
    assert.equal(postRes.status, 405);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
