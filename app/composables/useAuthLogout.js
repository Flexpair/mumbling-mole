import { clearCredentials } from '../auth/credentials-service.js';
import { invalidateConnectionAttempt } from './connectionAttempt.js';
import { logger } from '../utils/logger.js';

const LOGOUT_TIMEOUT_MS = 1500;
let suppressNextProviderLogout = false;

export function shouldHandleProviderLogout() {
  if (!suppressNextProviderLogout) return true;
  suppressNextProviderLogout = false;
  return false;
}

export function resetSessionState({
  uiStore,
  audioStore,
  voiceStore,
  connectionStore,
  userStore,
  dialogStore,
}) {
  invalidateConnectionAttempt();
  uiStore.guacamoleFrame?.stop?.();
  audioStore.stopBeep();
  voiceStore.reset();
  connectionStore.disconnect();
  userStore.reset();
  dialogStore?.resetConnectDialog?.();
  uiStore.reset();
}

export async function logoutSession(dependencies, reload = () => globalThis.location.reload()) {
  suppressNextProviderLogout = false;
  clearCredentials();
  resetSessionState(dependencies);

  let timeoutId;
  try {
    await Promise.race([
      Promise.resolve().then(() => dependencies.auth.logout()),
      new Promise(resolve => {
        timeoutId = setTimeout(resolve, LOGOUT_TIMEOUT_MS);
      }),
    ]);
  } catch (error) {
    logger.error('[Auth] Logout failed:', error);
  } finally {
    clearTimeout(timeoutId);
    try {
      dependencies.auth.clearSession?.();
    } catch (error) {
      logger.error('[Auth] Could not clear local session:', error);
    }
  }

  reload();
}

export async function logoutForReauthentication(
  auth,
  reload = () => globalThis.location.reload()
) {
  const suppressProviderEvent = auth.supportsLogoutEventSuppression === true;
  if (!suppressProviderEvent) suppressNextProviderLogout = true;
  let providerLogoutObserved = false;
  let timedOut = false;
  let timeoutId;
  const controller = new AbortController();
  try {
    await Promise.race([
      Promise.resolve().then(() => auth.logout({
        suppressProviderEvent,
        signal: controller.signal,
      })).then(() => {
        providerLogoutObserved = true;
      }),
      new Promise(resolve => {
        timeoutId = setTimeout(() => {
          timedOut = true;
          controller.abort();
          resolve();
        }, LOGOUT_TIMEOUT_MS);
      }),
    ]);
  } catch (error) {
    if (error?.name !== 'AbortError') {
      logger.error('[Auth] Reauthentication logout failed:', error);
    }
  } finally {
    clearTimeout(timeoutId);
    if (!suppressProviderEvent && !providerLogoutObserved) suppressNextProviderLogout = false;
  }

  if (timedOut) {
    reload();
    return false;
  }
  return true;
}
