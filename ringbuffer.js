/*
   Copyright 2020 Google Inc.

   Licensed under the Apache License, Version 2.0 (the "License");
   you may not use this file except in compliance with the License.
   You may obtain a copy of the License at

     http://www.apache.org/licenses/LICENSE-2.0

   Unless required by applicable law or agreed to in writing, software
   distributed under the License is distributed on an "AS IS" BASIS,
   WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
   See the License for the specific language governing permissions and
   limitations under the License.
*/

const HEADER = {
  READ: 0,
  WRITE: 1
};

const HEADER_LENGTH = Object.keys(HEADER).length;
const HEADER_BYTE_LENGTH = Uint32Array.BYTES_PER_ELEMENT * HEADER_LENGTH;

const READER_STATE = {
  SIGNAL: 0,
  EOF: 1
};

const READER_STATE_LENGTH = Object.keys(READER_STATE).length;
const READER_STATE_BYTE_LENGTH = Int32Array.BYTES_PER_ELEMENT * READER_STATE_LENGTH;
const METADATA_BYTE_LENGTH = HEADER_BYTE_LENGTH + READER_STATE_BYTE_LENGTH;

// Indices are stored modulo (2 * size) in a Uint32Array, so 2 * size must fit in uint32.
const MAX_BUFFER_SIZE = 0x7FFFFFFF;

function assertSharedArrayBufferAvailable() {
  if (typeof SharedArrayBuffer === 'undefined') {
    throw new Error(
      'SharedArrayBuffer is not available. Ensure the page is cross-origin isolated '
      + '(Cross-Origin-Opener-Policy: same-origin and Cross-Origin-Embedder-Policy: require-corp).'
    );
  }
}

export default class RingBuffer {
  static from(sab) {
    return new RingBuffer(sab);
  }

  /*
    Creates a RingBuffer backed by a correctly sized SharedArrayBuffer.

    There can only be one writer and one reader.
  */
  static create(length) {
    assertSharedArrayBufferAvailable();

    if (!Number.isInteger(length) || length <= 0 || length > MAX_BUFFER_SIZE) {
      throw new RangeError(
        `RingBuffer length must be a positive integer <= ${MAX_BUFFER_SIZE}`
      );
    }

    const buffer = new SharedArrayBuffer(length + METADATA_BYTE_LENGTH);
    return new RingBuffer(buffer);
  }

  constructor(sab) {
    assertSharedArrayBufferAvailable();

    if (!sab) {
      throw new Error('SharedArrayBuffer is undefined');
    }
    if (!(sab instanceof SharedArrayBuffer)) {
      throw new TypeError('Parameter 0 is not a SharedArrayBuffer');
    }

    const dataSize = sab.byteLength - METADATA_BYTE_LENGTH;
    if (dataSize <= 0 || dataSize > MAX_BUFFER_SIZE) {
      throw new RangeError(
        `SharedArrayBuffer payload size must be between 1 and ${MAX_BUFFER_SIZE} bytes`
      );
    }

    this._size = dataSize;
    this._modulus = 2 * dataSize;
    this._sab = sab;
    this._header = new Uint32Array(sab, 0, HEADER_LENGTH);
    this._state = new Int32Array(sab, HEADER_BYTE_LENGTH, READER_STATE_LENGTH);
    this._body = new Uint8Array(sab, METADATA_BYTE_LENGTH, this._size);
  }

  get buffer() {
    return this._sab;
  }

  get remaining() {
    return this._size - this.length;
  }

  get size() {
    return this._size;
  }

  get length() {
    const readIndex = Atomics.load(this._header, HEADER.READ);
    const writeIndex = Atomics.load(this._header, HEADER.WRITE);

    return writeIndex >= readIndex
      ? writeIndex - readIndex
      : writeIndex + this._modulus - readIndex;
  }

  get eof() {
    // Load EOF before length so any writes preceding EOF = true are visible via happens-before.
    if (Atomics.load(this._state, READER_STATE.EOF) !== 1) {
      return false;
    }
    return this.length === 0;
  }

  set eof(val) {
    const eofVal = val ? 1 : 0;
    Atomics.store(this._state, READER_STATE.EOF, eofVal);
    Atomics.add(this._state, READER_STATE.SIGNAL, 1);
    Atomics.notify(this._state, READER_STATE.SIGNAL);
  }

  /*
    data: An Array or Uint8Array of bytes (0..255).
    attemptToFill (default: false): if true, writes as many bytes as fit
      and returns a slice of the bytes that could not be added.
  */
  append(data, attemptToFill = false) {
    if (!Array.isArray(data) && !(data instanceof Uint8Array)) {
      throw new TypeError('data must be an Array or Uint8Array of bytes');
    }

    if (Atomics.load(this._state, READER_STATE.EOF) === 1) {
      throw new Error('Cannot append to RingBuffer after EOF has been signaled');
    }

    const remaining = this.remaining;

    if (data.length > remaining && !attemptToFill) {
      throw new RangeError('Data being appended will overflow the buffer');
    }

    if (data.length === 0) {
      return undefined;
    }

    const writeCount = Math.min(data.length, remaining);

    if (writeCount > 0) {
      const writeIndex = Atomics.load(this._header, HEADER.WRITE);
      const writeStart = writeIndex % this._size;
      const firstLength = Math.min(writeCount, this._size - writeStart);
      const secondLength = writeCount - firstLength;

      const batch1 = data instanceof Uint8Array
        ? data.subarray(0, firstLength)
        : data.slice(0, firstLength);
      this._body.set(batch1, writeStart);

      if (secondLength > 0) {
        const batch2 = data instanceof Uint8Array
          ? data.subarray(firstLength, writeCount)
          : data.slice(firstLength, writeCount);
        this._body.set(batch2, 0);
      }

      const nextWriteIndex = (writeIndex + writeCount) % this._modulus;
      Atomics.store(this._header, HEADER.WRITE, nextWriteIndex);
      Atomics.add(this._state, READER_STATE.SIGNAL, 1);
      Atomics.notify(this._state, READER_STATE.SIGNAL);
    }

    if (attemptToFill && writeCount < data.length) {
      return data.slice(writeCount);
    }

    return undefined;
  }

  // Reads the next byte of data, or returns undefined if the buffer is empty.
  read() {
    const readIndex = Atomics.load(this._header, HEADER.READ);
    const writeIndex = Atomics.load(this._header, HEADER.WRITE);

    if (readIndex === writeIndex) {
      return undefined;
    }

    const value = Atomics.load(this._body, readIndex % this._size);
    const nextReadIndex = (readIndex + 1) % this._modulus;
    Atomics.store(this._header, HEADER.READ, nextReadIndex);

    return value;
  }

  // Blocks the calling Worker thread until a byte is available or EOF is reached.
  blockingRead() {
    while (true) {
      const signal = Atomics.load(this._state, READER_STATE.SIGNAL);
      const value = this.read();
      if (value !== undefined) {
        return value;
      }

      if (Atomics.load(this._state, READER_STATE.EOF) === 1) {
        return this.read();
      }

      Atomics.wait(this._state, READER_STATE.SIGNAL, signal);
    }
  }

  *readToHead() {
    let data;
    while ((data = this.read()) !== undefined) {
      yield data;
    }
  }

  clear() {
    Atomics.store(this._header, HEADER.READ, 0);
    Atomics.store(this._header, HEADER.WRITE, 0);
    Atomics.store(this._state, READER_STATE.EOF, 0);
    Atomics.add(this._state, READER_STATE.SIGNAL, 1);
    Atomics.notify(this._state, READER_STATE.SIGNAL);
  }
}

export { RingBuffer };
