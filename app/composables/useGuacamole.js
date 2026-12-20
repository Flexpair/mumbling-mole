import { logger } from '../utils/logger.js';

const GUACAMOLE_SESSION_STORAGE_KEY = 'GUAC_AUTH_TOKEN';

/**
 * Remove Guacamole's persisted authentication token so it cannot be reused
 * across Flexpair authentication sessions.
 *
 * @param {Storage} [storage]
 */
export function clearGuacamoleSession(storage) {
  try {
    const sessionStorage = storage ?? globalThis.localStorage;
    sessionStorage?.removeItem(GUACAMOLE_SESSION_STORAGE_KEY);
  } catch (error) {
    logger.warn('[Guacamole] Could not clear stored session:', error);
  }
}

/**
 * Revoke the current Guacamole server session (best effort, fire-and-forget).
 * Never rejects: all failures are logged as warnings.
 *
 * @param {Storage} [storage] - Storage holding the Guacamole token (defaults to localStorage)
 * @param {typeof fetch} [fetcher] - fetch implementation (defaults to globalThis.fetch)
 * @returns {Promise<void>}
 */
export function revokeGuacamoleSession(storage, fetcher = globalThis.fetch) {
  try {
    const sessionStorage = storage ?? globalThis.localStorage;
    const token = sessionStorage?.getItem(GUACAMOLE_SESSION_STORAGE_KEY);
    if (!token || typeof fetcher !== 'function') return Promise.resolve();

    return Promise.resolve(fetcher('/guacamole/api/session', {
      method: 'DELETE',
      headers: { 'Guacamole-Token': token },
      keepalive: true,
    })).then(response => {
      if (!response.ok && response.status !== 401) {
        logger.warn('[Guacamole] Could not revoke server session:', response.status);
      }
    }).catch(error => {
      logger.warn('[Guacamole] Could not revoke server session:', error);
    });
  } catch (error) {
    logger.warn('[Guacamole] Could not revoke server session:', error);
    return Promise.resolve();
  }
}

/**
 * Build a Guacamole URL without allowing credential values to alter fragment
 * parameters.
 *
 * @param {string} username
 * @param {string} password
 * @returns {string}
 */
export function buildGuacamoleSource(username, password) {
  return '/guacamole/#/?username=' + encodeURIComponent(username || '') +
    '&password=' + encodeURIComponent(password || '');
}

/**
 * Start the independent Guacamole iframe for an authorized user.
 * @param {string} guacLogin
 * @param {string} password
 * @param {Object} uiStore
 * @returns {boolean}
 */
export function startGuacamoleFrame(guacLogin, password, uiStore) {
  if (!uiStore.guacamoleFrame) {
    logger.warn('[Guacamole] Frame is not registered');
    return false;
  }

  uiStore.guacamoleFrame.start(guacLogin, password);
  uiStore.guacamoleFrame.show();
  return true;
}
