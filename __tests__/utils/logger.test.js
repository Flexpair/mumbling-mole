/**
 * Logger Tests
 */
import { jest, describe, it, expect } from '@jest/globals';
import { logger } from '../../app/utils/logger.js';

describe('logger', () => {
  it.each(['log', 'warn', 'error'])('forwards %s calls with all arguments to the console', (level) => {
    const consoleSpy = jest.spyOn(console, level).mockImplementation(() => {});
    const error = new Error('boom');

    try {
      logger[level]('[TAG] %s failed:', 'step', error);

      expect(consoleSpy).toHaveBeenCalledTimes(1);
      expect(consoleSpy).toHaveBeenCalledWith('[TAG] %s failed:', 'step', error);
    } finally {
      consoleSpy.mockRestore();
    }
  });

  it('writes to the console that is installed at call time', () => {
    const originalConsole = globalThis.console;
    const replacementConsole = { log: jest.fn(), warn: jest.fn(), error: jest.fn() };
    globalThis.console = replacementConsole;

    try {
      logger.warn('[TAG] replaced console');
    } finally {
      globalThis.console = originalConsole;
    }

    expect(replacementConsole.warn).toHaveBeenCalledWith('[TAG] replaced console');
  });
});
