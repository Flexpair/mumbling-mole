/**
 * Playback Buffer Processor Tests
 *
 * Loads the AudioWorklet processor with stand-ins for the worklet scope globals.
 */
import { jest, describe, it, expect, beforeAll, afterAll } from '@jest/globals';

const FRAME = new Float32Array(960);
let registeredName;
let PlaybackBufferProcessor;

beforeAll(async () => {
  globalThis.AudioWorkletProcessor = class {
    port = { postMessage: jest.fn(), onmessage: null };
  };
  globalThis.registerProcessor = (name, processorClass) => {
    registeredName = name;
    PlaybackBufferProcessor = processorClass;
  };

  await import('../../app/audio/playback-buffer-processor.js');
});

afterAll(() => {
  delete globalThis.AudioWorkletProcessor;
  delete globalThis.registerProcessor;
});

function sendFrames(processor, count) {
  for (let i = 0; i < count; i++) {
    processor.port.onmessage({ data: { type: 'data', data: FRAME } });
  }
}

describe('playback-buffer-processor', () => {
  it('registers under the name BufferQueueNode instantiates', () => {
    expect(registeredName).toBe('playback-buffer-processor');
    expect(PlaybackBufferProcessor).toEqual(expect.any(Function));
  });

  it('reports every 100th dropped packet to the main thread', () => {
    const processor = new PlaybackBufferProcessor();

    // The first 25 frames fill the queue; each further frame drops the oldest one.
    sendFrames(processor, 25 + 99);
    expect(processor.port.postMessage).not.toHaveBeenCalled();

    sendFrames(processor, 1);
    expect(processor.port.postMessage).toHaveBeenCalledWith({ type: 'dropped', count: 100 });

    sendFrames(processor, 100);
    expect(processor.port.postMessage).toHaveBeenLastCalledWith({ type: 'dropped', count: 200 });
    expect(processor.port.postMessage).toHaveBeenCalledTimes(2);
  });
});
