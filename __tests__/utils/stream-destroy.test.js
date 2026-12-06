import { jest, describe, it, expect, beforeAll, beforeEach } from '@jest/globals';
import { EventEmitter } from 'node:events';

// Mirrors the browser node:stream polyfill, whose Duplex lacks destroy().
class PolyfillDuplex extends EventEmitter {
  push() { return true; }
}

jest.unstable_mockModule('node:stream', () => ({ Duplex: PolyfillDuplex }));

const { default: ensureDestroy } = await import('../../app/utils/stream-destroy.js');
const { default: websocketStream } = await import('../../app/utils/websocket-stream-lite.js');

const nextTick = () => new Promise((resolve) => process.nextTick(resolve));

describe('ensureDestroy', () => {
  it('installs an idempotent destroy that tears down and emits error and close', async () => {
    const stream = new PolyfillDuplex();
    const teardown = jest.fn();
    const onError = jest.fn();
    const onClose = jest.fn();
    stream.on('error', onError).on('close', onClose);
    const error = new Error('boom');

    ensureDestroy(stream, teardown);
    expect(stream.destroy(error)).toBe(stream);
    stream.destroy(error);
    await nextTick();

    expect(stream.destroyed).toBe(true);
    expect(teardown).toHaveBeenCalledTimes(1);
    expect(teardown).toHaveBeenCalledWith(error);
    expect(onError).toHaveBeenCalledWith(error);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('does not raise an unhandled error when nobody listens', async () => {
    const stream = ensureDestroy(new PolyfillDuplex());
    const onClose = jest.fn();
    stream.on('close', onClose);

    stream.destroy(new Error('late failure'));
    await nextTick();

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('keeps an existing destroy implementation', () => {
    const stream = new PolyfillDuplex();
    const destroy = jest.fn();
    stream.destroy = destroy;

    ensureDestroy(stream);

    expect(stream.destroy).toBe(destroy);
  });
});

describe('websocket-stream-lite with the browser stream polyfill', () => {
  let socket;

  beforeAll(() => {
    globalThis.WebSocket = jest.fn(() => socket);
    globalThis.WebSocket.OPEN = 1;
  });

  beforeEach(() => {
    socket = { send: jest.fn(), close: jest.fn(), readyState: 0 };
  });

  it('turns a socket error into a stream error instead of throwing', async () => {
    const stream = websocketStream('wss://example.com/murmur', ['binary']);
    const onError = jest.fn();
    stream.on('error', onError);

    expect(() => socket.onerror(new Event('error'))).not.toThrow();
    await nextTick();

    expect(socket.close).toHaveBeenCalled();
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: 'WebSocket error' }));
  });
});
