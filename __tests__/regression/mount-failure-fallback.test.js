/**
 * REGRESSION TEST: Mount failure fallback exposed raw error details
 *
 * When the Vue app failed to mount, app/index.js rendered error.message on the
 * fallback screen (SAST rule datadog/javascript-errorinfoleak). Users must only
 * see the generic message; error details belong in the console log.
 */
import { jest, it, expect } from '@jest/globals';

const auth = {
  on: jest.fn(),
  init: jest.fn(),
  getCurrentUser: jest.fn(),
};
const mountFailure = new Error('Internal diagnostic detail that must stay out of the page');
const vueApp = {
  use: jest.fn(),
  directive: jest.fn(),
  provide: jest.fn(),
  mount: jest.fn(() => { throw mountFailure; }),
};
jest.unstable_mockModule('../../app/auth/AuthFactory', () => ({ default: { create: () => auth } }));
jest.unstable_mockModule('vue', () => ({ createApp: () => vueApp }));
jest.unstable_mockModule('pinia', () => ({ createPinia: () => ({ install() {/* empty */} }), setActivePinia: jest.fn() }));
jest.unstable_mockModule('../../app/components/App.vue', () => ({ default: {} }));
jest.unstable_mockModule('../../app/plugins/pinia-debug', () => ({ createPiniaDebugPlugin: jest.fn() }));
jest.unstable_mockModule('../../app/stores/userStore', () => ({ useUserStore: () => ({}) }));
jest.unstable_mockModule('../../app/stores/audioStore', () => ({ useAudioStore: () => ({}) }));
jest.unstable_mockModule('../../app/stores/voiceStore', () => ({ useVoiceStore: () => ({}) }));
jest.unstable_mockModule('../../app/stores/uiStore', () => ({ useUIStore: () => ({}) }));
jest.unstable_mockModule('../../app/stores/dialogStore', () => ({ useDialogStore: () => ({ connectDialog: {} }) }));
jest.unstable_mockModule('../../app/stores/settingsStore', () => ({ useSettingsStore: () => ({ initWithDefaults: jest.fn() }) }));
jest.unstable_mockModule('../../app/stores/connectionStore', () => ({ useConnectionStore: () => ({}) }));
jest.unstable_mockModule('../../app/audio/voice', () => ({ enumMicrophones: jest.fn() }));
jest.unstable_mockModule('../../app/localize', () => ({ translate: jest.fn() }));
jest.unstable_mockModule('../../app/composables/index.js', () => ({ vTooltip: {}, announceToScreenReader: jest.fn() }));
jest.unstable_mockModule('../../app/auth/credentials-service.js', () => ({ clearCredentials: jest.fn() }));

it('shows a generic message without error details when the app fails to mount', async () => {
  const documentListeners = jest.spyOn(document, 'addEventListener');
  const windowListeners = jest.spyOn(globalThis, 'addEventListener');
  const errorLog = jest.spyOn(console, 'error').mockImplementation(() => {});
  const previousOnload = globalThis.onload;
  const previousBody = document.body.innerHTML;
  document.body.innerHTML = '<div id="app"></div>';
  globalThis.mumbleWebConfig = { settings: {}, defaults: {} };
  auth.init.mockReturnValue(new Promise(() => {}));

  try {
    await import('../../app/index.js');
    await globalThis.onload();

    const appElement = document.getElementById('app');
    expect(errorLog).toHaveBeenCalledWith('[VUE] Failed to mount App:', mountFailure);
    expect(appElement.querySelector('h2')?.textContent).toBe('Failed to load application');
    expect(appElement.querySelector('p')?.textContent).toBe('Please refresh the page or contact support.');
    expect(document.body.textContent).not.toContain(mountFailure.message);
  } finally {
    for (const [type, listener, options] of documentListeners.mock.calls) {
      document.removeEventListener(type, listener, options);
    }
    for (const [type, listener, options] of windowListeners.mock.calls) {
      globalThis.removeEventListener(type, listener, options);
    }
    documentListeners.mockRestore();
    windowListeners.mockRestore();
    errorLog.mockRestore();
    document.body.innerHTML = previousBody;
    globalThis.onload = previousOnload;
    delete globalThis.mumbleWebConfig;
    delete globalThis.mumbleUi;
    delete globalThis.mumbleLog;
  }
});
