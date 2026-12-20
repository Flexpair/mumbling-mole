/**
 * Jest Setup
 * 
 * Global test setup - runs once before all tests.
 * Provides browser API mocks and test utilities.
 */

import { jest } from '@jest/globals';
import { TextEncoder, TextDecoder } from 'node:util';

// jsdom does not expose TextEncoder/TextDecoder globally; protobufjs (used by
// mumble-streams) requires them at import time for UTF-8 encoding/decoding.
if (typeof globalThis.TextEncoder === 'undefined') {
  globalThis.TextEncoder = TextEncoder;
}
if (typeof globalThis.TextDecoder === 'undefined') {
  globalThis.TextDecoder = TextDecoder;
}

// Mock AudioContext (Web Audio API)
class MockAudioContext {
  state = 'suspended';
  sampleRate = 48000;
  destination = { connect: jest.fn() };
  _resumeCount = 0;

  async resume() {
    this._resumeCount++;
    this.state = 'running';
  }

  async suspend() {
    this.state = 'suspended';
  }

  createAnalyser() {
    return {
      fftSize: 2048,
      frequencyBinCount: 1024,
      connect: jest.fn(),
      disconnect: jest.fn(),
      getByteFrequencyData: jest.fn(),
      getFloatFrequencyData: jest.fn(),
    };
  }

  createGain() {
    return {
      gain: { value: 1 },
      connect: jest.fn(),
      disconnect: jest.fn(),
    };
  }

  createMediaStreamSource() {
    return {
      connect: jest.fn(),
      disconnect: jest.fn(),
    };
  }
}

globalThis.AudioContext = MockAudioContext;

// Mock AudioWorkletNode (not fully supported in jsdom)
globalThis.AudioWorkletNode = class MockAudioWorkletNode {
  constructor() {
    this.port = {
      postMessage: jest.fn(),
      onmessage: null,
    };
  }
  connect() {/* empty */}
  disconnect() {/* empty */}
};

// Mock Web Worker
global.Worker = class Worker {
  constructor(stringUrl) {
    this.url = stringUrl;
    this.onmessage = jest.fn();
    this.onerror = () => {/* empty */};
  }
  postMessage(msg) {
    // No-op for tests unless mocked specifically
  }
  terminate() {/* empty */}
  addEventListener(type, listener) {
    if (type === 'message') this.onmessage = listener;
    if (type === 'error') this.onerror = listener;
  }
  removeEventListener() {/* empty */}
};

// Mock localStorage (jsdom provides this, but ensure it's clean)
// Only clear if localStorage is defined (jsdom environment)
beforeEach(() => {
  if (typeof localStorage !== 'undefined') {
    localStorage.clear();
  }
});

globalThis.console = {
  ...console,
  warn: jest.fn(),
  error: jest.fn(),
};

// Add custom matchers
expect.extend({
  toBeWithinRange(received, floor, ceiling) {
    const pass = received >= floor && received <= ceiling;
    if (pass) {
      return {
        message: () => `expected ${received} not to be within range ${floor} - ${ceiling}`,
        pass: true,
      };
    } else {
      return {
        message: () => `expected ${received} to be within range ${floor} - ${ceiling}`,
        pass: false,
      };
    }
  },
});
