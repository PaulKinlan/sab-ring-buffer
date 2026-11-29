import RingBuffer from './ringbuffer.js';

onmessage = (event) => {
  const workerName = self.name || 'blocking-worker';

  try {
    const payload = event.data;
    const sab = payload instanceof SharedArrayBuffer ? payload : payload?.buffer;
    const reportEvery = Number.isInteger(payload?.reportEvery) && payload.reportEvery > 0
      ? payload.reportEvery
      : 50000;

    const rb = RingBuffer.from(sab);
    let count = 0;
    let checksum = 0;
    const previewBytes = [];

    while (true) {
      const byte = rb.blockingRead();
      if (byte === undefined) {
        break;
      }

      count++;
      checksum = (checksum + byte) >>> 0;
      if (previewBytes.length < 128) {
        previewBytes.push(byte);
      }

      if (count % reportEvery === 0) {
        postMessage({
          type: 'progress',
          name: workerName,
          count,
          checksum,
          remaining: rb.remaining
        });
      }
    }

    postMessage({
      type: 'done',
      name: workerName,
      count,
      checksum,
      previewBytes
    });
  } catch (error) {
    postMessage({
      type: 'error',
      name: workerName,
      message: error instanceof Error ? error.message : String(error)
    });
  }
};
