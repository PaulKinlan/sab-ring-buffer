# Ring Buffer using a SharedArrayBuffer

A single-producer, single-consumer (SPSC) lock-free byte ring buffer backed by a `SharedArrayBuffer` and `Atomics`. Designed for streaming byte data from a main window thread to a Web Worker (including blocking reads via `Atomics.wait` when the worker runs busy loops or WASM).

## Requirements & Cross-Origin Isolation

Browsers require **Cross-Origin Isolation** to enable `SharedArrayBuffer`. Any server hosting this demo must serve pages and worker scripts with:

```http
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
```

Node.js `>=20.0.0` is supported for running the included zero-dependency dev server and automated tests.

## Quick Start

```bash
# Start the local dev server (sets COOP/COEP headers on port 8080 by default)
npm start

# Run automated tests (wrap-around, Atomics/worker_threads, dev server headers)
npm test

# Run syntax check
npm run check
```

Then open `http://127.0.0.1:8080/` in a browser.

## API Usage

### Create a RingBuffer

`RingBuffer.create(byteCount)` allocates a `SharedArrayBuffer` sized for `byteCount` bytes of payload plus internal atomic headers and state.

```js
import RingBuffer from './ringbuffer.js';

const rb = RingBuffer.create(1024);
```

### Re-initialize a RingBuffer in a Worker

`RingBuffer.from(sab)` wraps an existing `SharedArrayBuffer` passed over `postMessage`.

```js
// Main thread
worker.postMessage(rb.buffer);

// Worker thread
onmessage = (event) => {
  const rb = RingBuffer.from(event.data);
};
```

### Access the Raw Buffer

`rb.buffer` returns the underlying `SharedArrayBuffer`.

```js
const sab = rb.buffer;
```

### Append Data to a RingBuffer

`append(data, attemptToFill = false)` appends bytes from an `Array` or `Uint8Array`. If `attemptToFill` is `false` (default) and `data.length > rb.remaining`, a `RangeError` is thrown.

```js
const rb = RingBuffer.create(5);
rb.append([1, 2, 3, 4]);
```

If `attemptToFill` is `true` and the input does not completely fit, it writes as many bytes as fit and returns a slice containing the remaining items (or `undefined` if all bytes fit).

```js
const rb = RingBuffer.create(5);
rb.append([1, 2, 3, 4]);
const remaining = rb.append([5, 6, 7], true); // [6, 7]
```

### Read Bytes from a RingBuffer

- `read()` reads a single byte (`0`–`255`) and advances the read index, or returns `undefined` if empty.
- `blockingRead()` (intended for Worker threads) blocks using `Atomics.wait` until a byte is available or `eof` is signaled, returning `undefined` on EOF.
- `readToHead()` is a generator yielding all currently unread bytes.

```js
const rb = RingBuffer.create(1024);
rb.append([1, 2, 3, 4]);

const first = rb.read(); // 1
const rest = [...rb.readToHead()]; // [2, 3, 4]
```

### Signal EOF and Clear

```js
rb.eof = true;  // Wakes any blocked reader after remaining bytes are drained
rb.clear();     // Resets read/write indices and clears EOF
```
