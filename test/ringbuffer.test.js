import test from 'node:test';
import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import RingBuffer from '../ringbuffer.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ringBufferModuleUrl = pathToFileURL(path.resolve(__dirname, '../ringbuffer.js')).href;

test('validation errors on create, constructor, and append', () => {
  assert.throws(() => RingBuffer.create(0), RangeError);
  assert.throws(() => RingBuffer.create(-5), RangeError);
  assert.throws(() => RingBuffer.create(1.5), RangeError);
  assert.throws(() => RingBuffer.create('10'), RangeError);
  assert.throws(() => RingBuffer.create(0x80000000), RangeError);

  assert.throws(() => new RingBuffer(), /undefined/);
  assert.throws(() => new RingBuffer(new ArrayBuffer(64)), TypeError);
  assert.throws(() => new RingBuffer(new SharedArrayBuffer(16)), RangeError);

  const rb = RingBuffer.create(4);
  assert.throws(() => rb.append('abc'), TypeError);
  assert.throws(() => rb.append(null), TypeError);
  assert.throws(() => rb.append([1, 2, 3, 4, 5]), RangeError);
});

test('basic append, read, readToHead, and clear', () => {
  const rb = RingBuffer.create(6);
  assert.equal(rb.size, 6);
  assert.equal(rb.length, 0);
  assert.equal(rb.remaining, 6);
  assert.equal(rb.eof, false);
  assert.equal(rb.read(), undefined);

  rb.append([1, 2, 3]);
  rb.append(new Uint8Array([4, 5]));
  assert.equal(rb.length, 5);
  assert.equal(rb.remaining, 1);

  assert.equal(rb.read(), 1);
  assert.deepEqual([...rb.readToHead()], [2, 3, 4, 5]);
  assert.equal(rb.length, 0);
  assert.equal(rb.remaining, 6);
  assert.equal(rb.read(), undefined);

  rb.append([10, 20, 30]);
  rb.clear();
  assert.equal(rb.length, 0);
  assert.equal(rb.remaining, 6);
  assert.equal(rb.read(), undefined);
});

test('wrap-around writes and reads across many cycles', () => {
  // Odd non-power-of-2 capacity exercises wrap-around + 2*size index wrap thoroughly.
  const rb = RingBuffer.create(7);

  let nextWrite = 0;
  let nextRead = 0;

  for (let cycle = 0; cycle < 50; cycle++) {
    const batch = [];
    for (let i = 0; i < 5; i++) {
      batch.push((nextWrite++) & 0xff);
    }
    rb.append(batch);
    assert.equal(rb.length, 5);
    assert.equal(rb.remaining, 2);

    // Partial read (3 bytes) leaves 2 bytes in buffer across wrap boundaries.
    for (let i = 0; i < 3; i++) {
      assert.equal(rb.read(), (nextRead++) & 0xff);
    }
    assert.equal(rb.length, 2);

    // Fill the remaining 5 bytes (always wraps around end of backing array).
    const fill = [];
    for (let i = 0; i < 5; i++) {
      fill.push((nextWrite++) & 0xff);
    }
    rb.append(fill);
    assert.equal(rb.length, 7);
    assert.equal(rb.remaining, 0);

    // Drain all 7 bytes and verify exact byte order.
    const drained = [...rb.readToHead()];
    assert.equal(drained.length, 7);
    for (const byte of drained) {
      assert.equal(byte, (nextRead++) & 0xff);
    }
    assert.equal(rb.length, 0);
  }
});

test('attemptToFill handles wrapping, full buffers, and Uint8Array slices', () => {
  // Case 1: writeStart = 1, readStart = 3, size = 5 => remaining = 2, size - writeStart = 4.
  // Regression test: batch1 must be capped by remaining (2), not (size - writeStart) (4)!
  const rb = RingBuffer.create(5);
  rb.append([10, 20, 30, 40]);
  assert.equal(rb.read(), 10);
  assert.equal(rb.read(), 20);
  assert.equal(rb.read(), 30);
  // Now readIndex=3, writeIndex=4 (length=1, remaining=4)
  rb.append([50, 60]);
  // Now readIndex=3, writeIndex=6 (writeStart=1, length=3, remaining=2)
  assert.equal(rb.length, 3);
  assert.equal(rb.remaining, 2);

  const overflow = rb.append([70, 80, 90, 100], true);
  assert.deepEqual(overflow, [90, 100]);
  assert.equal(rb.length, 5);
  assert.equal(rb.remaining, 0);
  assert.deepEqual([...rb.readToHead()], [40, 50, 60, 70, 80]);

  // Case 2: wrap-around partial fill where batch2 takes remaining bytes.
  rb.clear();
  rb.append([1, 2, 3, 4]);
  assert.equal(rb.read(), 1);
  // readIndex=1, writeIndex=4 (writeStart=4, length=3, remaining=2)
  const overflow2 = rb.append(new Uint8Array([5, 6, 7, 8]), true);
  assert.ok(overflow2 instanceof Uint8Array);
  assert.deepEqual([...overflow2], [7, 8]);
  assert.deepEqual([...rb.readToHead()], [2, 3, 4, 5, 6]);

  // Case 3: buffer completely full (remaining === 0).
  rb.append([1, 2, 3, 4, 5]);
  assert.deepEqual(rb.append([6, 7], true), [6, 7]);
  assert.deepEqual([...rb.readToHead()], [1, 2, 3, 4, 5]);

  // Case 4: everything fits with attemptToFill = true returns undefined.
  assert.equal(rb.append([11, 12], true), undefined);
  assert.deepEqual([...rb.readToHead()], [11, 12]);
});

test('eof semantics and clear reset', () => {
  const rb = RingBuffer.create(8);
  assert.equal(rb.eof, false);

  rb.append([1, 2, 3]);
  rb.eof = true;
  // Unread data still present, so eof must remain false until drained.
  assert.equal(rb.eof, false);
  assert.throws(() => rb.append([4]), /EOF/);

  assert.deepEqual([...rb.readToHead()], [1, 2, 3]);
  assert.equal(rb.eof, true);

  // clear() resets indices and EOF flag for reuse.
  rb.clear();
  assert.equal(rb.eof, false);
  rb.append([9]);
  assert.deepEqual([...rb.readToHead()], [9]);
});

function spawnConsumerWorker(sab) {
  const code = `
    import { parentPort, workerData } from 'node:worker_threads';
    import RingBuffer from ${JSON.stringify(ringBufferModuleUrl)};

    const rb = RingBuffer.from(workerData.sab);
    const received = [];
    let checksum = 0;

    while (true) {
      const value = rb.blockingRead();
      if (value === undefined) break;
      checksum = (checksum + value) >>> 0;
      received.push(value);
    }

    parentPort.postMessage({ count: received.length, bytes: received, checksum, eof: rb.eof });
  `;

  return new Worker(code, {
    eval: true,
    workerData: { sab }
  });
}

test('blockingRead wakes across worker_threads on delayed writes and EOF', async () => {
  const rb = RingBuffer.create(16);
  const worker = spawnConsumerWorker(rb.buffer);

  const resultPromise = new Promise((resolve, reject) => {
    worker.once('message', resolve);
    worker.once('error', reject);
  });

  // Give consumer time to block on empty buffer before first append.
  await new Promise((r) => setTimeout(r, 30));
  rb.append([10, 20, 30]);

  await new Promise((r) => setTimeout(r, 30));
  rb.append([40, 50]);
  rb.eof = true;

  const result = await resultPromise;
  await worker.terminate();

  assert.deepEqual(result.bytes, [10, 20, 30, 40, 50]);
  assert.equal(result.eof, true);
});

test('blockingRead handles pre-populated buffer followed by immediate EOF', async () => {
  const rb = RingBuffer.create(8);
  rb.append([1, 2, 3, 4, 5, 6]);
  rb.eof = true;

  const worker = spawnConsumerWorker(rb.buffer);
  const result = await new Promise((resolve, reject) => {
    worker.once('message', resolve);
    worker.once('error', reject);
  });
  await worker.terminate();

  assert.deepEqual(result.bytes, [1, 2, 3, 4, 5, 6]);
  assert.equal(result.eof, true);
});

test('blockingRead high-volume multi-wrap SPSC stress test with worker_threads', async () => {
  const totalBytes = 100000;
  // Prime buffer size forces wrap-around at misaligned boundaries ~98 times.
  const rb = RingBuffer.create(1021);

  const code = `
    import { parentPort, workerData } from 'node:worker_threads';
    import RingBuffer from ${JSON.stringify(ringBufferModuleUrl)};

    const rb = RingBuffer.from(workerData.sab);
    let count = 0;
    let mismatches = 0;
    let checksum = 0;

    while (true) {
      const value = rb.blockingRead();
      if (value === undefined) break;
      const expected = count & 0xff;
      if (value !== expected) mismatches++;
      checksum = (checksum + value) >>> 0;
      count++;
    }

    parentPort.postMessage({ count, mismatches, checksum, eof: rb.eof });
  `;

  const worker = new Worker(code, {
    eval: true,
    workerData: { sab: rb.buffer }
  });

  const resultPromise = new Promise((resolve, reject) => {
    worker.once('message', resolve);
    worker.once('error', reject);
  });

  let written = 0;
  let expectedChecksum = 0;

  while (written < totalBytes) {
    const remaining = rb.remaining;
    if (remaining === 0) {
      await new Promise((r) => setTimeout(r, 1));
      continue;
    }

    const batchLen = Math.min(317, totalBytes - written, remaining);
    const batch = new Uint8Array(batchLen);
    for (let i = 0; i < batchLen; i++) {
      const byte = (written + i) & 0xff;
      batch[i] = byte;
      expectedChecksum = (expectedChecksum + byte) >>> 0;
    }
    rb.append(batch);
    written += batchLen;
  }

  rb.eof = true;

  const result = await resultPromise;
  await worker.terminate();

  assert.equal(result.count, totalBytes);
  assert.equal(result.mismatches, 0);
  assert.equal(result.checksum, expectedChecksum);
  assert.equal(result.eof, true);
});
