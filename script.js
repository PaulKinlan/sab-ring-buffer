import RingBuffer from './ringbuffer.js';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

const elements = {
  isolationBanner: document.getElementById('isolation-banner'),
  metricIsolated: document.getElementById('metric-isolated'),
  metricCapacity: document.getElementById('metric-capacity'),
  metricUsage: document.getElementById('metric-usage'),
  metricEof: document.getElementById('metric-eof'),
  progress: document.getElementById('buffer-progress'),
  progressLabelText: document.getElementById('progress-label-text'),
  appendForm: document.getElementById('append-form'),
  messageInput: document.getElementById('message-input'),
  sendBtn: document.getElementById('send-btn'),
  eofBtn: document.getElementById('eof-btn'),
  resetBtn: document.getElementById('reset-btn'),
  benchmarkBtn: document.getElementById('benchmark-btn'),
  liveStatus: document.getElementById('live-status'),
  eventLog: document.getElementById('event-log')
};

const logLines = [];
let pollingRb = null;
let pollingWorker = null;
let benchmarkWorker = null;
let benchmarkRunning = false;

function appendLog(message) {
  const timestamp = new Date().toLocaleTimeString('en-US', { hour12: false });
  logLines.push(`[${timestamp}] ${message}`);
  if (logLines.length > 60) {
    logLines.shift();
  }
  elements.eventLog.textContent = logLines.join('\n');
}

function setStatus(message) {
  elements.liveStatus.textContent = message;
}

function updateMetrics(rb) {
  if (!rb) {
    elements.metricCapacity.textContent = 'Unavailable';
    elements.metricUsage.textContent = '—';
    elements.metricEof.textContent = '—';
    elements.progress.value = 0;
    elements.progressLabelText.textContent = '0%';
    return;
  }

  const used = rb.length;
  const pct = rb.size > 0 ? Math.round((used / rb.size) * 100) : 0;
  elements.metricCapacity.textContent = `${rb.size} B`;
  elements.metricUsage.textContent = `${used} B / ${rb.remaining} B`;
  elements.metricEof.textContent = rb.eof ? 'Yes' : 'No';
  elements.progress.value = pct;
  elements.progressLabelText.textContent = `${pct}%`;
}

function disableControls() {
  elements.sendBtn.disabled = true;
  elements.eofBtn.disabled = true;
  elements.resetBtn.disabled = true;
  elements.benchmarkBtn.disabled = true;
}

function startPollingSession() {
  if (pollingWorker) {
    pollingWorker.terminate();
  }

  pollingRb = RingBuffer.create(256);
  pollingWorker = new Worker('./worker.js', { type: 'module', name: 'polling-worker' });

  pollingWorker.addEventListener('message', (event) => {
    const msg = event.data;
    if (!msg) return;

    if (msg.type === 'data') {
      const text = decoder.decode(new Uint8Array(msg.bytes));
      appendLog(`Polling worker read ${msg.bytes.length} B: "${text}"`);
      setStatus(`Polling worker received ${msg.bytes.length} bytes.`);
      updateMetrics(pollingRb);
    } else if (msg.type === 'eof') {
      appendLog('Polling worker observed EOF and stopped.');
      setStatus('Polling worker finished (EOF).');
      elements.sendBtn.disabled = true;
      elements.eofBtn.disabled = true;
      updateMetrics(pollingRb);
    } else if (msg.type === 'error') {
      appendLog(`Polling worker error: ${msg.message}`);
      setStatus(`Polling worker error: ${msg.message}`);
    }
  });

  pollingWorker.addEventListener('error', (event) => {
    appendLog(`Polling worker runtime error: ${event.message}`);
    setStatus(`Polling worker runtime error: ${event.message}`);
  });

  pollingWorker.postMessage({ buffer: pollingRb.buffer, intervalMs: 50 });
  elements.sendBtn.disabled = false;
  elements.eofBtn.disabled = false;
  updateMetrics(pollingRb);
}

function runBlockingBenchmark(totalBytes = 1024 * 1024, reportEvery = 250000) {
  if (benchmarkRunning) return;
  benchmarkRunning = true;
  elements.benchmarkBtn.disabled = true;

  if (benchmarkWorker) {
    benchmarkWorker.terminate();
  }

  const bufferSize = 10 * 1024;
  const rb = RingBuffer.create(bufferSize);
  benchmarkWorker = new Worker('./blocking-worker.js', {
    type: 'module',
    name: 'rbWorkerBlockingFill'
  });

  let expectedChecksum = 0;
  let written = 0;
  const chunkSize = 1000;
  const startTime = performance.now();

  setStatus(`Running ${(totalBytes / 1024).toFixed(0)} KiB blocking-worker test…`);
  appendLog(`Starting blocking worker test (${totalBytes} bytes across ${bufferSize} B SAB).`);

  benchmarkWorker.addEventListener('message', (event) => {
    const msg = event.data;
    if (!msg) return;

    if (msg.type === 'progress') {
      appendLog(`Blocking worker progress: ${msg.count.toLocaleString()} bytes read`);
    } else if (msg.type === 'done') {
      const elapsedMs = Math.round(performance.now() - startTime);
      const valid = msg.count === totalBytes && msg.checksum === expectedChecksum;
      const summary = valid
        ? `Verified ${msg.count.toLocaleString()} bytes in ${elapsedMs} ms (checksum 0x${msg.checksum.toString(16)}).`
        : `Mismatch: expected ${totalBytes} bytes (0x${expectedChecksum.toString(16)}), got ${msg.count} (0x${msg.checksum.toString(16)}).`;
      appendLog(`Blocking worker done: ${summary}`);
      setStatus(summary);
      benchmarkRunning = false;
      elements.benchmarkBtn.disabled = false;
      benchmarkWorker.terminate();
      benchmarkWorker = null;
    } else if (msg.type === 'error') {
      appendLog(`Blocking worker error: ${msg.message}`);
      setStatus(`Blocking worker error: ${msg.message}`);
      benchmarkRunning = false;
      elements.benchmarkBtn.disabled = false;
    }
  });

  benchmarkWorker.addEventListener('error', (event) => {
    appendLog(`Blocking worker runtime error: ${event.message}`);
    setStatus(`Blocking worker runtime error: ${event.message}`);
    benchmarkRunning = false;
    elements.benchmarkBtn.disabled = false;
  });

  benchmarkWorker.postMessage({ buffer: rb.buffer, reportEvery });

  const pump = () => {
    while (written < totalBytes && rb.remaining > 0) {
      const batchLen = Math.min(chunkSize, totalBytes - written, rb.remaining);
      const batch = new Uint8Array(batchLen);
      for (let i = 0; i < batchLen; i++) {
        const val = (written + i) & 0xff;
        batch[i] = val;
        expectedChecksum = (expectedChecksum + val) >>> 0;
      }
      rb.append(batch);
      written += batchLen;
    }

    if (written < totalBytes) {
      setTimeout(pump, 1);
    } else {
      rb.eof = true;
    }
  };

  setTimeout(pump, 0);
}

function init() {
  const isIsolated = Boolean(window.crossOriginIsolated);
  const hasSab = typeof SharedArrayBuffer !== 'undefined';

  elements.metricIsolated.textContent = isIsolated ? 'Yes' : 'No';

  if (!isIsolated || !hasSab) {
    elements.isolationBanner.classList.add('status-error');
    elements.isolationBanner.textContent =
      'SharedArrayBuffer is unavailable because this page is not cross-origin isolated. '
      + 'Serve with Cross-Origin-Opener-Policy: same-origin and Cross-Origin-Embedder-Policy: require-corp.';
    setStatus('Cross-origin isolation required.');
    appendLog('Cannot start workers: SharedArrayBuffer requires COOP/COEP headers.');
    updateMetrics(null);
    disableControls();
    return;
  }

  elements.isolationBanner.classList.add('status-ok');
  elements.isolationBanner.textContent =
    'Cross-origin isolated: SharedArrayBuffer and Atomics are active.';

  startPollingSession();

  // Send an initial greeting so the live demo immediately demonstrates worker round-trip.
  const initialBytes = encoder.encode('RingBuffer ready!');
  pollingRb.append(initialBytes);
  updateMetrics(pollingRb);

  elements.appendForm.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!pollingRb) return;

    const text = elements.messageInput.value;
    if (!text) return;

    try {
      const bytes = encoder.encode(text);
      const overflow = pollingRb.append(bytes, true);
      updateMetrics(pollingRb);

      if (overflow && overflow.length > 0) {
        appendLog(`Wrote ${bytes.length - overflow.length} B; ${overflow.length} B did not fit yet.`);
        setStatus(`Buffer full: wrote ${bytes.length - overflow.length} of ${bytes.length} bytes.`);
      } else {
        appendLog(`Main thread appended ${bytes.length} B: "${text}"`);
        setStatus(`Appended ${bytes.length} bytes to RingBuffer.`);
      }
    } catch (error) {
      appendLog(`Append failed: ${error.message}`);
      setStatus(`Append failed: ${error.message}`);
    }
  });

  elements.eofBtn.addEventListener('click', () => {
    if (!pollingRb) return;
    pollingRb.eof = true;
    updateMetrics(pollingRb);
    appendLog('Main thread signaled EOF.');
    setStatus('Signaled EOF to polling worker.');
  });

  elements.resetBtn.addEventListener('click', () => {
    startPollingSession();
    appendLog('Reset polling RingBuffer and restarted worker.');
    setStatus('RingBuffer reset and ready.');
  });

  elements.benchmarkBtn.addEventListener('click', () => {
    runBlockingBenchmark(1024 * 1024, 250000);
  });
}

init();
