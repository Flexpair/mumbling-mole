/**
 * Application logger.
 *
 * Modules report diagnostics through this facade instead of calling the
 * console directly, so console access stays in a single place.
 */

function write(level, args) {
  // Resolve the console on every call: tests replace globalThis.console
  // (jest.setup.js) and spy on its methods after modules have been imported.
  globalThis.console[level](...args);
}

export const logger = {
  log: (...args) => write('log', args),
  warn: (...args) => write('warn', args),
  error: (...args) => write('error', args),
};
