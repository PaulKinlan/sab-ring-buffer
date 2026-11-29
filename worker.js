import RingBuffer from './ringbuffer.js';

let pollTimer = null;

function stopPolling() {
  if (pollTimer !== null) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

onmessage = (event) => {
  try {
    const payload = event.data;

    if (payload && payload.type === 'stop') {
      stopPolling();
      postMessage({ type: 'stopped' });
      return;
    }

    const sab = payload instanceof SharedArrayBuffer ? payload : payload?.buffer;
    const intervalMs = typeof payload?.intervalMs === 'number' && payload.intervalMs > 0
      ? payload.intervalMs
      : 100;

    const rb = RingBuffer.from(sab);
    stopPolling();

    const drain = () => {
      const bytes = [...rb.readToHead()];
      if (bytes.length > 0) {
        postMessage({
          type: 'data',
          bytes,
          length: rb.length,
          remaining: rb.remaining
        });
      }

      if (rb.eof) {
        stopPolling();
        postMessage({ type: 'eof' });
      }
    };

    drain();
    if (!rb.eof) {
      pollTimer = setInterval(drain, intervalMs);
    }
  } catch (error) {
    stopPolling();
    postMessage({
      type: 'error',
      message: error instanceof Error ? error.message : String(error)
    });
  }
};
