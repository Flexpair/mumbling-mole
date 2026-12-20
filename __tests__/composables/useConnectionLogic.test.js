/**
 * useConnectionLogic Tests
 * 
 * Tests for the connection orchestration composable
 */
import { jest, describe, it, expect, beforeEach, afterEach } from '@jest/globals';

// Mock all Vue reactivity
jest.unstable_mockModule('vue', () => ({
  ref: (val) => ({ value: val, __v_isRef: true }),
  shallowRef: (val) => ({ value: val, __v_isRef: true }),
  computed: (fn) => ({ value: typeof fn === 'function' ? fn() : fn }),
  watch: jest.fn(() => () => {/* empty */}),
  reactive: (o) => o,
  markRaw: (o) => o,
  nextTick: async () => {/* empty */},
  effectScope: () => ({ active: true, run: fn => fn(), stop: () => {/* empty */} }),
  getCurrentScope: () => null,
  onScopeDispose: () => {/* empty */},
  toRaw: (o) => o,
  isRef: (r) => r?.__v_isRef === true,
}));

// Mock localize
jest.unstable_mockModule('../../app/localize', () => ({
  translate: jest.fn((key) => key),
}));

// Create mock stores
const mockConnectionStore = {
  connect: jest.fn().mockResolvedValue({
    root: { name: 'Root' },
    self: { session: 1, username: 'TestUser', __ui: {} },
    users: new Map(),
    setAudioQuality: jest.fn(),
    on: jest.fn(),
  }),
  disconnect: jest.fn(),
  getClient: jest.fn(() => null),
  registerChannel: jest.fn(),
};

function createClient(name) {
  return {
    name,
    root: { name: 'Root' },
    self: { session: 1, username: name, __ui: {} },
    users: new Map(),
    setAudioQuality: jest.fn(),
    on: jest.fn(),
    disconnect: jest.fn(),
  };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

const mockAudioStore = {
  audioContext: { sampleRate: 48000 },
  initializeAudioContext: jest.fn().mockResolvedValue({}),
  micPermissionDenied: false,
  clearAudioLock: jest.fn(),
  stopBeep: jest.fn(),
  resetBeeper: jest.fn(),
  beeperReady: false,
  initializePersistentBeeper: jest.fn().mockResolvedValue(null),
  audioLockActive: false,
};
let cachedAudioContextRead;
Object.defineProperty(mockAudioStore, 'audioContext', {
  configurable: true,
  get() {
    cachedAudioContextRead?.();
    return this._audioContext;
  },
  set(value) {
    this._audioContext = value;
  },
});

const mockVoiceStore = {
  isLoopbackMode: false,
  voiceHandler: null,
  voiceHandlerReady: false,
  setupVoiceForConnection: jest.fn().mockResolvedValue(undefined),
  updateVoiceHandler: jest.fn(),
  setMute: jest.fn(),
  endVoiceHandler: jest.fn(),
  stopVoiceCapture: jest.fn(),
  reset: jest.fn(() => {
    mockVoiceStore.stopVoiceCapture();
    mockVoiceStore.endVoiceHandler();
    mockVoiceStore.isLoopbackMode = false;
    mockVoiceStore.voiceHandlerReady = false;
  }),
  loopbackDominantFrequency: 0,
};

const mockUIStore = {
  guacamoleFrame: null,
  messageConfirmed: false,
  showNotice: jest.fn(),
};

const mockUserStore = {
  thisUser: null,
  selfMute: false,
  registerUser: jest.fn(),
  reset: jest.fn(() => {
    mockUserStore.thisUser = null;
    mockUserStore.selfMute = false;
  }),
};

const mockSettingsStore = {
  samplesPerPacket: 960,
  audioBitrate: 40000,
};

const mockDialogStore = {
  connectDialog: { isTestActive: false },
  sampleRateDialog: { sampleRate: null, connectionParams: null },
  showConnectDialog: jest.fn(),
  showSampleRateDialog: jest.fn(),
  showErrorDialog: jest.fn(),
};

jest.unstable_mockModule('../../app/stores/connectionStore', () => ({
  useConnectionStore: () => mockConnectionStore,
}));

jest.unstable_mockModule('../../app/stores/audioStore', () => ({
  useAudioStore: () => mockAudioStore,
}));

jest.unstable_mockModule('../../app/stores/voiceStore', () => ({
  useVoiceStore: () => mockVoiceStore,
}));

jest.unstable_mockModule('../../app/stores/uiStore', () => ({
  useUIStore: () => mockUIStore,
}));

jest.unstable_mockModule('../../app/stores/userStore', () => ({
  useUserStore: () => mockUserStore,
}));

jest.unstable_mockModule('../../app/stores/settingsStore', () => ({
  useSettingsStore: () => mockSettingsStore,
}));

jest.unstable_mockModule('../../app/stores/dialogStore', () => ({
  useDialogStore: () => mockDialogStore,
}));

// Mock credentials service
const MUMBLE_USERNAME = 'Test User (3ff34ed40e9ac98f)';
const mockFetchCredentials = jest.fn().mockResolvedValue({
  mumblePassword: 'test-password',
  mumbleUsername: MUMBLE_USERNAME,
  guacamoleUser: 'watcher',
  guacamolePassword: 'guac-password'
});
const mockClearCredentials = jest.fn();

jest.unstable_mockModule('../../app/auth/credentials-service.js', () => ({
  fetchCredentials: mockFetchCredentials,
  clearCredentials: mockClearCredentials
}));

const mockStartGuacamoleFrame = jest.fn();
const mockLogoutForReauthentication = jest.fn().mockResolvedValue(undefined);
const mockDebugLog = jest.fn();

jest.unstable_mockModule('../../app/composables/useGuacamole.js', () => ({
  startGuacamoleFrame: mockStartGuacamoleFrame,
}));

jest.unstable_mockModule('../../app/composables/useAuthLogout.js', () => ({
  logoutForReauthentication: mockLogoutForReauthentication,
}));

jest.unstable_mockModule('../../app/utils/debug-utils.js', () => ({
  debugLog: mockDebugLog,
}));

const { useConnectionLogic } = await import('../../app/composables/useConnectionLogic.js');

describe('useConnectionLogic', () => {
  let logic;
  let mockAuth;
  let originalAlert;

  beforeEach(() => {
    jest.clearAllMocks();
    mockStartGuacamoleFrame.mockReset();
    mockLogoutForReauthentication.mockResolvedValue(true);
    
    // Reset store state
    mockUserStore.thisUser = null;
    mockVoiceStore.isLoopbackMode = false;
    mockAudioStore.audioContext = { sampleRate: 48000 };
    cachedAudioContextRead = undefined;
    mockAudioStore.micPermissionDenied = false;
    mockAudioStore.beeperReady = false;
    mockVoiceStore.voiceHandlerReady = false;
    mockUIStore.guacamoleFrame = null;
    mockDialogStore.connectDialog.isTestActive = false;
    mockConnectionStore.connect.mockResolvedValue(createClient('default'));
    mockConnectionStore.getClient.mockReturnValue(null);
    
    mockAuth = {
      currentUser: jest.fn(() => ({
        id: 'test-user',
        token: { access_token: 'test-jwt-token' },
        app_metadata: {
          roles: ['watch', 'listen'],
        },
      })),
      getCurrentUser: jest.fn(async () => mockAuth.currentUser()),
      getAccessToken: jest.fn().mockResolvedValue('test-jwt-token'),
      openAuth: jest.fn().mockResolvedValue(undefined),
      logout: jest.fn().mockResolvedValue(undefined),
    };
    
    // Reset credentials mock
    mockFetchCredentials.mockReset();
    mockFetchCredentials.mockResolvedValue({
      mumblePassword: 'test-password',
      mumbleUsername: MUMBLE_USERNAME,
      guacamoleUser: 'watcher',
      guacamolePassword: 'guac-password'
    });
    
    originalAlert = globalThis.alert;
    globalThis.alert = jest.fn();
    
    logic = useConnectionLogic({ auth: mockAuth });
  });

  afterEach(() => {
    globalThis.alert = originalAlert;
  });


  describe('connected()', () => {
    it('should return false when not connected', () => {
      mockUserStore.thisUser = null;
      expect(logic.connected()).toBe(false);
    });

    it('should return true when connected', () => {
      mockUserStore.thisUser = { session: 1 };
      expect(logic.connected()).toBe(true);
    });
  });

  describe('connect()', () => {
    it('fetches a fresh single-use credential when connecting again after disconnect', async () => {
      mockFetchCredentials
        .mockResolvedValueOnce({
          mumbleUsername: MUMBLE_USERNAME,
          mumblePassword: 'first-session',
          guacamoleUser: 'watcher',
          guacamolePassword: 'guac-password',
        })
        .mockResolvedValueOnce({
          mumbleUsername: MUMBLE_USERNAME,
          mumblePassword: 'second-session',
          guacamoleUser: 'watcher',
          guacamolePassword: 'guac-password',
        });

      await logic.connect({ host: 'host', port: 64738, username: 'user', password: 'pass' });
      logic.resetClient();
      await logic.connect({ host: 'host', port: 64738, username: 'user', password: 'pass' });

      expect(mockFetchCredentials).toHaveBeenCalledTimes(2);
      expect(mockFetchCredentials).toHaveBeenNthCalledWith(1, 'test-jwt-token', { forceRefresh: true });
      expect(mockFetchCredentials).toHaveBeenNthCalledWith(2, 'test-jwt-token', { forceRefresh: true });
      expect(mockConnectionStore.connect).toHaveBeenNthCalledWith(1, {
        host: 'host',
        port: 64738,
        username: MUMBLE_USERNAME,
        password: 'first-session',
        tokens: [],
        accessToken: 'test-jwt-token',
      });
      expect(mockConnectionStore.connect).toHaveBeenNthCalledWith(2, {
        host: 'host',
        port: 64738,
        username: MUMBLE_USERNAME,
        password: 'second-session',
        tokens: [],
        accessToken: 'test-jwt-token',
      });
    });

    it('should connect to the named host and port with server-issued credentials', async () => {
      await logic.connect({
        host: 'named-host',
        port: 4242,
        username: 'dialog-user',
        password: 'dialog-password',
        tokens: ['access-token'],
      });

      expect(mockConnectionStore.connect).toHaveBeenCalledTimes(1);
      expect(mockConnectionStore.connect).toHaveBeenCalledWith({
        host: 'named-host',
        port: 4242,
        username: MUMBLE_USERNAME,
        password: 'test-password',
        tokens: ['access-token'],
        accessToken: 'test-jwt-token',
      });
    });

    it('should show the error dialog when auth is not provided', async () => {
      const logicNoAuth = useConnectionLogic({});
      
      await logicNoAuth.connect({ host: 'host', port: 64738, username: 'user', password: 'pass' });
      
      expect(mockDialogStore.showErrorDialog).toHaveBeenCalledWith({
        type: 'generic',
        reason: 'Authentication system not initialized. Please refresh the page.',
      });
      expect(globalThis.alert).not.toHaveBeenCalled();
      expect(mockFetchCredentials).not.toHaveBeenCalled();
      expect(mockConnectionStore.connect).not.toHaveBeenCalled();
    });

    it('should show a non-blocking notice when user is not authenticated', async () => {
      mockAuth.currentUser.mockReturnValue(null);
      
      await logic.connect({ host: 'host', port: 64738, username: 'user', password: 'pass' });
      
      expect(mockUIStore.showNotice).toHaveBeenCalledWith('Failed to authenticate. Please log in again.');
      expect(globalThis.alert).not.toHaveBeenCalled();
      expect(mockAuth.openAuth).toHaveBeenCalledWith('login');
    });

    it('should show the reauthentication notice before opening login', async () => {
      mockAuth.currentUser.mockReturnValue(null);

      await logic.connect({ host: 'host', port: 64738, username: 'user', password: 'pass' });

      expect(mockUIStore.showNotice).toHaveBeenCalledTimes(1);
      expect(mockUIStore.showNotice.mock.invocationCallOrder[0])
        .toBeLessThan(mockAuth.openAuth.mock.invocationCallOrder[0]);
    });

    it('should request login when credentials reject the authenticated token', async () => {
      mockFetchCredentials.mockRejectedValue(Object.assign(new Error('Invalid or expired token'), {
        status: 401,
      }));
      
      await logic.connect({ host: 'host', port: 64738, username: 'user', password: 'pass' });
      
      expect(mockUIStore.showNotice).toHaveBeenCalledWith(
        'Failed to authenticate. Please log in again.'
      );
      expect(globalThis.alert).not.toHaveBeenCalled();
      expect(mockLogoutForReauthentication).toHaveBeenCalledWith(mockAuth);
      expect(mockAuth.openAuth).toHaveBeenCalledWith('login');
    });

    it('should preserve the authenticated session when credentials are temporarily unavailable', async () => {
      const credentialsError = Object.assign(new Error('Auth provider misconfigured'), {
        status: 503,
      });
      mockFetchCredentials.mockRejectedValue(credentialsError);

      await logic.connect({ host: 'host', port: 64738, username: 'user', password: 'pass' });

      expect(mockLogoutForReauthentication).not.toHaveBeenCalled();
      expect(mockAuth.openAuth).not.toHaveBeenCalled();
      expect(mockDialogStore.showErrorDialog).toHaveBeenCalledWith(
        credentialsError,
        expect.objectContaining({ host: 'host', port: 64738, username: 'user' })
      );
    });

    it('should not open login when reauthentication logout requires a reload', async () => {
      mockFetchCredentials.mockRejectedValue(Object.assign(new Error('Invalid or expired token'), {
        status: 401,
      }));
      mockLogoutForReauthentication.mockResolvedValueOnce(false);

      await logic.connect({ host: 'host', port: 64738, username: 'user', password: 'pass' });

      expect(mockAuth.openAuth).not.toHaveBeenCalled();
    });

    it('should not open stale reauthentication over a newer connection', async () => {
      const staleLogout = deferred();
      mockFetchCredentials
        .mockRejectedValueOnce(Object.assign(new Error('Invalid or expired token'), { status: 401 }))
        .mockResolvedValueOnce({
          mumblePassword: 'current-password',
          mumbleUsername: 'Current User (3ff34ed40e9ac98f)',
          guacamoleUser: 'watcher',
          guacamolePassword: 'current-guac-password',
        });
      mockLogoutForReauthentication.mockReturnValueOnce(staleLogout.promise);

      const staleConnection = logic.connect({ host: 'stale-host', port: 64738, username: 'stale-user', password: 'pass' });
      for (let attempt = 0; attempt < 20 && !mockLogoutForReauthentication.mock.calls.length; attempt++) {
        await Promise.resolve();
      }
      expect(mockLogoutForReauthentication).toHaveBeenCalledTimes(1);

      await useConnectionLogic({ auth: mockAuth })
        .connect({ host: 'current-host', port: 64738, username: 'current-user', password: 'pass' });
      staleLogout.resolve(true);
      await staleConnection;

      expect(mockAuth.openAuth).not.toHaveBeenCalled();
      expect(mockConnectionStore.connect).toHaveBeenCalledTimes(1);
      expect(mockConnectionStore.connect).toHaveBeenCalledWith({
        host: 'current-host',
        port: 64738,
        username: 'Current User (3ff34ed40e9ac98f)',
        password: 'current-password',
        tokens: [],
        accessToken: 'test-jwt-token',
      });
    });

    it('should initialize audio context if not present', async () => {
      mockAudioStore.audioContext = null;

      await logic.connect({ host: 'host', port: 64738, username: 'user', password: 'pass' });

      expect(mockAudioStore.initializeAudioContext).toHaveBeenCalled();
    });

    it('should roll back when AudioContext initialization returns no context', async () => {
      mockAudioStore.audioContext = null;
      mockAudioStore.initializeAudioContext.mockResolvedValueOnce(null);

      await logic.connect({ host: 'host', port: 64738, username: 'user', password: 'pass' });

      expect(mockDialogStore.showErrorDialog).toHaveBeenCalledWith(
        expect.objectContaining({ message: expect.stringContaining('AudioContext') }),
        expect.objectContaining({ host: 'host', port: 64738 })
      );
      expect(mockVoiceStore.endVoiceHandler).toHaveBeenCalled();
      expect(mockConnectionStore.disconnect).toHaveBeenCalled();
      expect(mockConnectionStore.connect).not.toHaveBeenCalled();
    });

    it('should roll back and show an error when AudioContext initialization fails', async () => {
      const audioError = new Error('Audio initialization failed');
      mockAudioStore.audioContext = null;
      mockAudioStore.initializeAudioContext.mockRejectedValueOnce(audioError);

      await logic.connect({ host: 'host', port: 64738, username: 'user', password: 'pass' });

      expect(mockDialogStore.showErrorDialog).toHaveBeenCalledWith(
        audioError,
        expect.objectContaining({ host: 'host', port: 64738 })
      );
      expect(mockVoiceStore.endVoiceHandler).toHaveBeenCalled();
      expect(mockConnectionStore.disconnect).toHaveBeenCalled();
      expect(mockConnectionStore.connect).not.toHaveBeenCalled();
    });

    it('should show sample rate dialog for non-48kHz', async () => {
      mockAudioStore.audioContext = { sampleRate: 44100 };
      
      await logic.connect({ host: 'host', port: 64738, username: 'user', password: 'pass' });
      
      expect(mockDialogStore.showSampleRateDialog).toHaveBeenCalled();
      expect(mockDialogStore.sampleRateDialog.sampleRate).toBe(44100);
      expect(mockFetchCredentials).not.toHaveBeenCalled();
    });

    it('should proceed with 48kHz sample rate', async () => {
      mockAudioStore.audioContext = { sampleRate: 48000 };
      
      await logic.connect({ host: 'host', port: 64738, username: 'user', password: 'pass' });
      
      expect(mockDialogStore.showSampleRateDialog).not.toHaveBeenCalled();
      expect(mockVoiceStore.setupVoiceForConnection).toHaveBeenCalled();
    });

    it('should log the connection through the debug logger, not the console', async () => {
      const consoleLogSpy = jest.spyOn(console, 'log').mockImplementation(() => {});

      try {
        await logic.connect({ host: 'host', port: 64738, username: 'user', password: 'pass' });

        expect(mockDebugLog).toHaveBeenCalledWith('[useConnectionLogic]', 'logentry.connected');
        expect(consoleLogSpy).not.toHaveBeenCalled();
      } finally {
        consoleLogSpy.mockRestore();
      }
    });

    it('should replace an active loopback connection through the normal pipeline', async () => {
      mockVoiceStore.isLoopbackMode = true;
      mockUserStore.thisUser = { session: 1 };

      await logic.connect({ host: 'host', port: 64738, username: 'user', password: 'dialog-password' });

      expect(mockConnectionStore.disconnect).toHaveBeenCalled();
      expect(mockVoiceStore.isLoopbackMode).toBe(false);
      expect(mockConnectionStore.connect).toHaveBeenCalledWith({
        host: 'host',
        port: 64738,
        username: MUMBLE_USERNAME,
        password: 'test-password',
        tokens: [],
        accessToken: 'test-jwt-token',
      });
      expect(mockStartGuacamoleFrame).toHaveBeenCalledWith(
        'watcher',
        'guac-password',
        mockUIStore
      );
    });

    it('should keep Mumble connected when Guacamole startup throws', async () => {
      const guacamoleError = new Error('Remote desktop is not ready');
      mockStartGuacamoleFrame.mockImplementationOnce(() => {
        throw guacamoleError;
      });

      await logic.connect({ host: 'host', port: 64738, username: 'user', password: 'dialog-password' });

      expect(mockConnectionStore.connect).toHaveBeenCalled();
      expect(mockConnectionStore.disconnect).toHaveBeenCalledTimes(1);
      expect(mockUserStore.thisUser).not.toBeNull();
      expect(mockDialogStore.showErrorDialog).not.toHaveBeenCalled();
    });

    it('should not wait for Guacamole before completing the Mumble connection', async () => {
      const guacamoleStarted = deferred();
      mockStartGuacamoleFrame.mockImplementationOnce(() => {
        guacamoleStarted.resolve();
        return new Promise(() => {});
      });
      const connection = logic.connect({ host: 'host', port: 64738, username: 'user', password: 'pass' });
      await guacamoleStarted.promise;
      await connection;

      expect(mockUserStore.thisUser).not.toBeNull();
    });

    it('should stop after credentials when the auth session changes', async () => {
      mockFetchCredentials.mockImplementationOnce(async () => {
        logic.resetClient();
        return {
          mumblePassword: 'old-password',
          mumbleUsername: MUMBLE_USERNAME,
          guacamoleUser: 'watcher',
          guacamolePassword: 'old-guac-password',
        };
      });

      await logic.connect({ host: 'host', port: 64738, username: 'user', password: 'pass' });

      expect(mockVoiceStore.setupVoiceForConnection).toHaveBeenCalled();
      expect(mockConnectionStore.connect).not.toHaveBeenCalled();
      expect(mockStartGuacamoleFrame).not.toHaveBeenCalled();
    });

    it('should stop after audio initialization when the user logs out', async () => {
      mockAudioStore.audioContext = null;
      mockAudioStore.initializeAudioContext.mockImplementationOnce(async () => {
        logic.resetClient();
        mockAudioStore.audioContext = { sampleRate: 48000 };
      });

      await logic.connect({ host: 'host', port: 64738, username: 'user', password: 'pass' });

      expect(mockVoiceStore.setupVoiceForConnection).not.toHaveBeenCalled();
      expect(mockConnectionStore.connect).not.toHaveBeenCalled();
      expect(mockStartGuacamoleFrame).not.toHaveBeenCalled();
    });

    it('should stop before the sample-rate handoff when a cached AudioContext attempt is stale', async () => {
      mockAudioStore.audioContext = { sampleRate: 44100 };
      cachedAudioContextRead = () => logic.resetClient();

      await logic.connect({ host: 'old-host', port: 64738, username: 'old-user', password: 'pass' });

      expect(mockDialogStore.showSampleRateDialog).not.toHaveBeenCalled();
      expect(mockConnectionStore.connect).not.toHaveBeenCalled();
    });

    it('should stop existing microphone capture as soon as a new attempt starts', async () => {
      const identity = deferred();
      const nextAuth = {
        ...mockAuth,
        getCurrentUser: jest.fn(() => identity.promise),
      };
      mockVoiceStore.stopVoiceCapture.mockClear();

      const connection = useConnectionLogic({ auth: nextAuth })
        .connect({ host: 'next-host', port: 64738, username: 'next-user', password: 'pass' });

      expect(mockVoiceStore.stopVoiceCapture).toHaveBeenCalledTimes(1);

      identity.resolve(null);
      await connection;
    });

    it('should let only the newest connection attempt reach Mumble and Guacamole', async () => {
      const firstCredentials = deferred();
      const secondAuth = {
        ...mockAuth,
        getAccessToken: jest.fn().mockResolvedValue('new-session-token'),
      };
      mockAuth.getAccessToken.mockResolvedValue('old-session-token');
      mockFetchCredentials.mockImplementation(token => token === 'old-session-token'
        ? firstCredentials.promise
        : Promise.resolve({
          mumblePassword: 'new-password',
          mumbleUsername: 'New User (b059c9e4af70c9f6)',
          guacamoleUser: 'watcher',
          guacamolePassword: 'new-guac-password',
        }));

      const firstConnection = logic.connect({ host: 'old-host', port: 64738, username: 'old-user', password: 'pass' });
      const otherLogic = useConnectionLogic({ auth: secondAuth });
      const secondConnection = otherLogic.connect({ host: 'new-host', port: 64738, username: 'new-user', password: 'pass' });
      await secondConnection;
      firstCredentials.resolve({
        mumblePassword: 'old-password',
        mumbleUsername: 'Old User (3ff34ed40e9ac98f)',
        guacamoleUser: 'watcher',
        guacamolePassword: 'old-guac-password',
      });
      await firstConnection;

      expect(mockConnectionStore.connect).toHaveBeenCalledTimes(1);
      expect(mockConnectionStore.connect).toHaveBeenCalledWith({
        host: 'new-host',
        port: 64738,
        username: 'New User (b059c9e4af70c9f6)',
        password: 'new-password',
        tokens: [],
        accessToken: 'new-session-token',
      });
      expect(mockStartGuacamoleFrame).toHaveBeenCalledTimes(1);
      expect(mockStartGuacamoleFrame).toHaveBeenCalledWith(
        'watcher',
        'new-guac-password',
        mockUIStore
      );
    });

    it('should ignore queued client events after a replacement connection starts', async () => {
      jest.useFakeTimers();
      const staleClient = createClient('stale-user');
      const currentClient = createClient('current-user');
      mockConnectionStore.connect
        .mockResolvedValueOnce(staleClient)
        .mockResolvedValueOnce(currentClient);

      try {
        await logic.connect({ host: 'stale-host', port: 64738, username: 'stale-user', password: 'pass' });
        const staleNewUserHandler = staleClient.on.mock.calls
          .find(([eventName]) => eventName === 'newUser')[1];
        const staleMessageHandler = staleClient.on.mock.calls
          .find(([eventName]) => eventName === 'messageSent')[1];

        await logic.connect({ host: 'current-host', port: 64738, username: 'current-user', password: 'pass' });
        mockUserStore.registerUser.mockClear();
        mockUIStore.messageConfirmed = false;

        staleNewUserHandler({ session: 99, username: 'late-user' });
        staleMessageHandler('late message');

        expect(mockUserStore.registerUser).not.toHaveBeenCalled();
        expect(mockUIStore.messageConfirmed).toBe(false);
        expect(jest.getTimerCount()).toBe(0);
      } finally {
        jest.useRealTimers();
      }
    });

    it('should ignore a stale message confirmation timer after a replacement connection starts', async () => {
      jest.useFakeTimers();
      const staleClient = createClient('stale-user');
      const currentClient = createClient('current-user');
      mockConnectionStore.connect
        .mockResolvedValueOnce(staleClient)
        .mockResolvedValueOnce(currentClient);

      try {
        await logic.connect({ host: 'stale-host', port: 64738, username: 'stale-user', password: 'pass' });
        const staleMessageHandler = staleClient.on.mock.calls
          .find(([eventName]) => eventName === 'messageSent')[1];
        staleMessageHandler('stale message');
        jest.advanceTimersByTime(1000);

        const currentLogic = useConnectionLogic({ auth: mockAuth });
        await currentLogic.connect({ host: 'current-host', port: 64738, username: 'current-user', password: 'pass' });
        const currentMessageHandler = currentClient.on.mock.calls
          .find(([eventName]) => eventName === 'messageSent')[1];
        currentMessageHandler('current message');

        jest.advanceTimersByTime(1000);

        expect(mockUIStore.messageConfirmed).toBe(true);
      } finally {
        jest.useRealTimers();
      }
    });

    it('should ignore a stale unauthenticated session lookup after a newer connection succeeds', async () => {
      const staleIdentity = deferred();
      const staleAuth = {
        ...mockAuth,
        getCurrentUser: jest.fn(() => staleIdentity.promise),
        openAuth: jest.fn().mockResolvedValue(undefined),
      };
      const currentAuth = {
        ...mockAuth,
        getCurrentUser: jest.fn().mockResolvedValue({ id: 'current-user' }),
        getAccessToken: jest.fn().mockResolvedValue('current-token'),
      };

      const staleConnection = useConnectionLogic({ auth: staleAuth })
        .connect({ host: 'stale-host', port: 64738, username: 'stale-user', password: 'pass' });
      await useConnectionLogic({ auth: currentAuth })
        .connect({ host: 'current-host', port: 64738, username: 'current-user', password: 'pass' });

      staleIdentity.resolve(null);
      await staleConnection;

      expect(staleAuth.openAuth).not.toHaveBeenCalled();
      expect(mockUIStore.showNotice).not.toHaveBeenCalled();
      expect(mockConnectionStore.disconnect).toHaveBeenCalled();
      expect(mockConnectionStore.connect).toHaveBeenCalledTimes(1);
      expect(mockConnectionStore.connect).toHaveBeenCalledWith({
        host: 'current-host',
        port: 64738,
        username: MUMBLE_USERNAME,
        password: 'test-password',
        tokens: [],
        accessToken: 'current-token',
      });
    });

    it('should ignore a stale token lookup without superseding the newer credentials request', async () => {
      const staleToken = deferred();
      const currentCredentials = deferred();
      const staleAuth = {
        ...mockAuth,
        getAccessToken: jest.fn(() => staleToken.promise),
      };
      const currentAuth = {
        ...mockAuth,
        getAccessToken: jest.fn().mockResolvedValue('current-token'),
      };
      mockFetchCredentials.mockImplementation(token => {
        if (token === 'current-token') return currentCredentials.promise;
        return Promise.reject(new Error('stale token must not be fetched'));
      });

      const staleConnection = useConnectionLogic({ auth: staleAuth })
        .connect({ host: 'stale-host', port: 64738, username: 'stale-user', password: 'pass' });
      for (let attempt = 0; attempt < 20 && !staleAuth.getAccessToken.mock.calls.length; attempt++) {
        await Promise.resolve();
      }
      expect(staleAuth.getAccessToken).toHaveBeenCalledTimes(1);

      const currentConnection = useConnectionLogic({ auth: currentAuth })
        .connect({ host: 'current-host', port: 64738, username: 'current-user', password: 'pass' });
      await Promise.resolve();
      await Promise.resolve();

      staleToken.resolve('stale-token');
      currentCredentials.resolve({
        mumblePassword: 'current-password',
        mumbleUsername: 'Current User (3ff34ed40e9ac98f)',
        guacamoleUser: 'watcher',
        guacamolePassword: 'current-guac-password',
      });
      await Promise.all([staleConnection, currentConnection]);

      expect(mockFetchCredentials).toHaveBeenCalledTimes(1);
      expect(mockFetchCredentials).toHaveBeenCalledWith(
        'current-token',
        { forceRefresh: true }
      );
      expect(mockConnectionStore.connect).toHaveBeenCalledTimes(1);
      expect(mockConnectionStore.connect).toHaveBeenCalledWith({
        host: 'current-host',
        port: 64738,
        username: 'Current User (3ff34ed40e9ac98f)',
        password: 'current-password',
        tokens: [],
        accessToken: 'current-token',
      });
    });

    it('should clear a stored client superseded before post-connect setup', async () => {
      const nextIdentity = deferred();
      const staleClient = createClient('stale');
      const nextAuth = {
        ...mockAuth,
        getCurrentUser: jest.fn(() => nextIdentity.promise),
      };
      let nextConnection;

      mockConnectionStore.connect.mockImplementationOnce(async () => {
        mockConnectionStore.getClient.mockReturnValue(staleClient);
        nextConnection = useConnectionLogic({ auth: nextAuth })
          .connect({ host: 'next-host', port: 64738, username: 'next-user', password: 'pass' });
        return staleClient;
      });

      await logic.connect({ host: 'stale-host', port: 64738, username: 'stale-user', password: 'pass' });

      expect(mockConnectionStore.disconnect).toHaveBeenCalled();
      nextIdentity.resolve(null);
      await nextConnection;
    });
  });

  describe('connectLoopback()', () => {
    it('should set loopback mode before connecting', async () => {
      await logic.connectLoopback({ host: 'host', port: 64738, username: 'user', password: 'pass' });
      
      expect(mockVoiceStore.isLoopbackMode).toBe(true);
    });

    it('should keep the audio test active while connecting', async () => {
      const identity = deferred();
      const pendingAuth = {
        ...mockAuth,
        getCurrentUser: jest.fn(() => identity.promise),
      };
      mockDialogStore.connectDialog.isTestActive = true;

      const connection = useConnectionLogic({ auth: pendingAuth })
        .connectLoopback({ host: 'host', port: 64738, username: 'user', password: 'pass' });

      expect(mockDialogStore.connectDialog.isTestActive).toBe(true);

      identity.resolve(null);
      await connection;
    });

    it('should skip sample rate check in loopback mode', async () => {
      mockAudioStore.audioContext = { sampleRate: 44100 };
      
      await logic.connectLoopback({ host: 'host', port: 64738, username: 'user', password: 'pass' });
      
      // Should NOT show sample rate dialog in loopback mode
      expect(mockDialogStore.showSampleRateDialog).not.toHaveBeenCalled();
    });

    it('should ensure mic is not muted for loopback', async () => {
      mockUserStore.selfMute = true;
      
      await logic.connectLoopback({ host: 'host', port: 64738, username: 'user', password: 'pass' });
      
      expect(mockUserStore.selfMute).toBe(false);
    });

    it('should log the loopback connection through the debug logger', async () => {
      await logic.connectLoopback({ host: 'host', port: 64738, username: 'user', password: 'pass' });

      expect(mockDebugLog).toHaveBeenCalledWith('[useConnectionLogic]', 'logentry.connected_loopback');
    });

    it('should connect to the named host and port with server-issued credentials', async () => {
      await logic.connectLoopback({
        host: 'loopback-host',
        port: 4242,
        username: 'dialog-user',
        password: 'dialog-password',
        tokens: ['loopback-token'],
      });

      expect(mockConnectionStore.connect).toHaveBeenCalledWith({
        host: 'loopback-host',
        port: 4242,
        username: MUMBLE_USERNAME,
        password: 'test-password',
        tokens: ['loopback-token'],
        accessToken: 'test-jwt-token',
      });
    });
  });

  describe('resetClient()', () => {
    it('should stop beep', () => {
      logic.resetClient();
      expect(mockAudioStore.stopBeep).toHaveBeenCalled();
    });

    it('should disconnect', () => {
      logic.resetClient();
      expect(mockConnectionStore.disconnect).toHaveBeenCalled();
    });

    it('should release registered users and their resources', () => {
      mockUserStore.thisUser = { session: 1 };
      logic.resetClient();
      expect(mockUserStore.reset).toHaveBeenCalledTimes(1);
      expect(mockUserStore.thisUser).toBeNull();
    });

    it('should reset loopback mode', () => {
      mockVoiceStore.isLoopbackMode = true;
      logic.resetClient();
      expect(mockVoiceStore.isLoopbackMode).toBe(false);
    });
  });

  describe('sendMessage()', () => {
    it('should not send when not connected', () => {
      mockUserStore.thisUser = null;
      const mockTarget = { model: { sendMessage: jest.fn() } };
      
      logic.sendMessage(mockTarget, 'Hello');
      
      expect(mockTarget.model.sendMessage).not.toHaveBeenCalled();
    });

    it('should send message to target with model', () => {
      mockUserStore.thisUser = { channel: {} };
      const mockTarget = { model: { sendMessage: jest.fn() } };
      
      logic.sendMessage(mockTarget, 'Hello');
      
      expect(mockTarget.model.sendMessage).toHaveBeenCalledWith('Hello');
    });

    it('should send message to target with value.model', () => {
      mockUserStore.thisUser = { channel: {} };
      const mockTarget = { value: { model: { sendMessage: jest.fn() } } };
      
      logic.sendMessage(mockTarget, 'Hello');
      
      expect(mockTarget.value.model.sendMessage).toHaveBeenCalledWith('Hello');
    });

    it('should use thisUser channel as default target', () => {
      const mockChannel = { model: { sendMessage: jest.fn() } };
      mockUserStore.thisUser = { channel: mockChannel };
      
      logic.sendMessage(null, 'Hello');
      
      expect(mockChannel.model.sendMessage).toHaveBeenCalledWith('Hello');
    });
  });

  describe('startLoopbackTest()', () => {
    it('waits for a new loopback connection to settle', async () => {
      const connectionStarted = deferred();
      const connection = deferred();
      mockConnectionStore.connect.mockImplementationOnce(() => {
        connectionStarted.resolve();
        return connection.promise;
      });

      const settled = jest.fn();
      const start = logic.startLoopbackTest();
      const observed = start.then(settled);
      try {
        await connectionStarted.promise;
        await Promise.resolve();
        expect(settled).not.toHaveBeenCalled();
      } finally {
        connection.resolve(createClient('loopback'));
        await observed;
      }
      expect(settled).toHaveBeenCalledTimes(1);
    });

    it('propagates unexpected errors from starting a loopback connection', async () => {
      const failure = new Error('failed to reset audio');
      mockAudioStore.stopBeep.mockImplementationOnce(() => { throw failure; });

      await expect(logic.startLoopbackTest()).rejects.toBe(failure);
    });

    it('waits for a rejected loopback connection to be reported', async () => {
      const connectionStarted = deferred();
      const connection = deferred();
      const failure = new Error('connection failed');
      mockConnectionStore.connect.mockImplementationOnce(() => {
        connectionStarted.resolve();
        return connection.promise;
      });

      const start = logic.startLoopbackTest();
      await connectionStarted.promise;
      connection.reject(failure);
      await start;

      expect(mockDialogStore.showErrorDialog).toHaveBeenCalledWith(
        failure, expect.objectContaining({ isLoopback: true }),
      );
    });

    it('should connect to the default loopback target when disconnected', async () => {
      await logic.startLoopbackTest();

      expect(mockVoiceStore.isLoopbackMode).toBe(true);
      expect(mockConnectionStore.connect).toHaveBeenCalledWith({
        host: 'localhost',
        port: 64738,
        username: MUMBLE_USERNAME,
        password: 'test-password',
        tokens: [],
        accessToken: 'test-jwt-token',
      });
    });

    it('should set loopback mode when already connected', async () => {
      mockUserStore.thisUser = { session: 1 };
      
      await logic.startLoopbackTest();
      
      expect(mockVoiceStore.isLoopbackMode).toBe(true);
    });

    it('should end existing voice handler when connected', async () => {
      mockUserStore.thisUser = { session: 1 };
      mockVoiceStore.voiceHandler = {};
      
      await logic.startLoopbackTest();
      
      expect(mockVoiceStore.setMute).toHaveBeenCalledWith(true);
      expect(mockVoiceStore.endVoiceHandler).toHaveBeenCalled();
    });

    it('should initialize beeper when connected', async () => {
      mockUserStore.thisUser = { session: 1 };
      
      await logic.startLoopbackTest();
      
      expect(mockAudioStore.initializePersistentBeeper).toHaveBeenCalled();
    });
  });

  describe('updateVoiceHandler()', () => {
    it('should call voiceStore.updateVoiceHandler', () => {
      logic.updateVoiceHandler();
      
      expect(mockVoiceStore.updateVoiceHandler).toHaveBeenCalled();
    });

    it('should mute when audio lock is active', () => {
      mockAudioStore.audioLockActive = true;
      mockVoiceStore.isLoopbackMode = false;
      
      logic.updateVoiceHandler();
      
      expect(mockVoiceStore.setMute).toHaveBeenCalledWith(true);
    });

    it('should not mute in loopback mode', () => {
      mockVoiceStore.isLoopbackMode = true;
      
      logic.updateVoiceHandler();
      
      expect(mockVoiceStore.setMute).toHaveBeenCalledWith(false);
    });
  });

  describe('performConnect()', () => {
    it('should setup voice for connection', async () => {
      await logic.connect({ host: 'h', port: 1, username: 'u', password: 'p' });
      
      expect(mockVoiceStore.setupVoiceForConnection).toHaveBeenCalledWith(true, null);
    });

    it('should show an error when voice setup fails', async () => {
      const setupError = new Error('Audio setup failed');
      mockVoiceStore.setupVoiceForConnection.mockRejectedValueOnce(setupError);

      await logic.connect({ host: 'h', port: 1, username: 'u', password: 'p' });

      expect(mockDialogStore.showErrorDialog).toHaveBeenCalledWith(
        setupError,
        expect.objectContaining({ host: 'h', port: 1 })
      );
      expect(mockConnectionStore.connect).not.toHaveBeenCalled();
      expect(mockVoiceStore.endVoiceHandler).toHaveBeenCalled();
      expect(mockConnectionStore.disconnect).toHaveBeenCalled();
    });

    it('should wait for voice capture readiness before connecting Mumble', async () => {
      const voiceReady = deferred();
      mockVoiceStore.setupVoiceForConnection.mockReturnValueOnce(voiceReady.promise);

      const connection = logic.connect({ host: 'h', port: 1, username: 'u', password: 'p' });
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();

      expect(mockConnectionStore.connect).not.toHaveBeenCalled();
      expect(mockStartGuacamoleFrame).not.toHaveBeenCalled();
      expect(mockFetchCredentials).not.toHaveBeenCalled();

      voiceReady.resolve(jest.fn());
      await connection;
      expect(mockFetchCredentials).toHaveBeenCalledTimes(1);
      expect(mockConnectionStore.connect).toHaveBeenCalledTimes(1);
    });

    it('should set loopback mode if specified', async () => {
      await logic.connectLoopback({ host: 'h', port: 1, username: 'u', password: 'p' });
      
      expect(mockVoiceStore.isLoopbackMode).toBe(true);
    });

    it('should reject a dialog continuation after its auth session changes', async () => {
      mockAudioStore.audioContext = { sampleRate: 44100 };
      await logic.connect({ host: 'h', port: 1, username: 'u', password: 'p' });
      const connectionParams = mockDialogStore.sampleRateDialog.connectionParams;
      logic.resetClient();

      jest.clearAllMocks();
      await logic.performConnect(connectionParams, { audioEnabled: false });

      expect(mockVoiceStore.setupVoiceForConnection).not.toHaveBeenCalled();
      expect(mockConnectionStore.connect).not.toHaveBeenCalled();
      expect(mockStartGuacamoleFrame).not.toHaveBeenCalled();
    });

    it('should cancel the pending sample-rate continuation and restore the retry dialog', async () => {
      mockAudioStore.audioContext = { sampleRate: 44100 };
      await logic.connect({ host: 'h', port: 1, username: 'u', password: 'p' });
      const connectionParams = mockDialogStore.sampleRateDialog.connectionParams;

      logic.cancelConnect(connectionParams);

      expect(mockClearCredentials).toHaveBeenCalled();
      expect(mockVoiceStore.endVoiceHandler).toHaveBeenCalled();
      expect(mockDialogStore.showConnectDialog).toHaveBeenCalledTimes(1);
      jest.clearAllMocks();

      await logic.performConnect(connectionParams, { audioEnabled: false });

      expect(mockVoiceStore.setupVoiceForConnection).not.toHaveBeenCalled();
      expect(mockConnectionStore.connect).not.toHaveBeenCalled();
    });

    it('should stop attempt-owned voice capture when superseded during setup', async () => {
      const voiceSetup = deferred();
      const stopVoiceInput = jest.fn();
      mockVoiceStore.setupVoiceForConnection.mockImplementationOnce(() => voiceSetup.promise);

      const connection = logic.connect({ host: 'h', port: 1, username: 'u', password: 'p' });
      for (let attempt = 0; attempt < 10 && !mockVoiceStore.setupVoiceForConnection.mock.calls.length; attempt++) {
        await Promise.resolve();
      }
      expect(mockVoiceStore.setupVoiceForConnection).toHaveBeenCalledTimes(1);
      logic.resetClient();
      voiceSetup.resolve(stopVoiceInput);
      await connection;

      expect(stopVoiceInput).toHaveBeenCalledTimes(1);
      expect(mockConnectionStore.connect).not.toHaveBeenCalled();
    });
  });

  describe('connect() edge cases', () => {
    it('should show a login notice when user has no app_metadata', async () => {
      mockAuth.getCurrentUser.mockResolvedValueOnce({ id: 'test-user' });
      mockAuth.getAccessToken.mockResolvedValueOnce(null);
      
      await logic.connect({ host: 'host', port: 1234, username: 'user', password: 'pass' });
      
      expect(mockUIStore.showNotice).toHaveBeenCalledWith(
        'Failed to authenticate. Please log in again.'
      );
    });

    it('should handle user without access_token gracefully', async () => {
      mockAuth.getAccessToken.mockResolvedValueOnce(null);
      
      await logic.connect({ host: 'host', port: 1234, username: 'user', password: 'pass' });
      
      // Should show auth error since no token available
      expect(mockUIStore.showNotice).toHaveBeenCalledWith(
        'Failed to authenticate. Please log in again.'
      );
    });

    it('should show sample rate dialog for non-48kHz audio', async () => {
      mockAudioStore.audioContext = { sampleRate: 44100 };
      
      await logic.connect({ host: 'host', port: 1234, username: 'user', password: 'pass' });
      
      expect(mockDialogStore.showSampleRateDialog).toHaveBeenCalled();
    });

    it('should skip sample rate check in loopback mode', async () => {
      mockAudioStore.audioContext = { sampleRate: 44100 };
      
      // Use connectLoopback instead of connect
      await logic.connectLoopback({ host: 'host', port: 1234, username: 'user', password: 'pass' });
      
      // Should not show sample rate dialog in loopback mode
      expect(mockDialogStore.showSampleRateDialog).not.toHaveBeenCalled();
    });
  });

  describe('connected()', () => {
    it('should return false when thisUser is null', () => {
      mockUserStore.thisUser = null;
      
      expect(logic.connected()).toBe(false);
    });

    it('should return true when thisUser exists', () => {
      mockUserStore.thisUser = { session: 1 };
      
      expect(logic.connected()).toBe(true);
    });
  });

  describe('disconnect()', () => {
    it('should call connectionStore.disconnect', async () => {
      logic.resetClient();
      
      expect(mockConnectionStore.disconnect).toHaveBeenCalled();
    });

    it('should reset loopback mode', async () => {
      mockVoiceStore.isLoopbackMode = true;
      
      logic.resetClient();
      
      expect(mockVoiceStore.isLoopbackMode).toBe(false);
    });
  });

  describe('connection error handling', () => {
    it('should roll back and show an error when Mumble connection fails', async () => {
      const testError = new Error('Connection refused');
      mockUIStore.guacamoleFrame = { stop: jest.fn() };
      mockDialogStore.connectDialog.isTestActive = true;
      mockConnectionStore.connect.mockRejectedValueOnce(testError);
      
      await logic.connect({ host: 'host', port: 1234, username: 'user', password: 'pass' });
      
      expect(mockDialogStore.showErrorDialog).toHaveBeenCalled();
      expect(globalThis.alert).not.toHaveBeenCalled();
      expect(mockUIStore.guacamoleFrame.stop).toHaveBeenCalled();
      expect(mockVoiceStore.endVoiceHandler).toHaveBeenCalled();
      expect(mockConnectionStore.disconnect).toHaveBeenCalled();
      expect(mockUserStore.thisUser).toBeNull();
      expect(mockVoiceStore.isLoopbackMode).toBe(false);
      expect(mockDialogStore.connectDialog.isTestActive).toBe(false);
    });
  });

  describe('_setupGuacamoleFrame edge cases', () => {
    it('should not show guacamole when no login in loopback mode', async () => {
      mockVoiceStore.isLoopbackMode = true;
      mockUIStore.guacamoleFrame = { start: jest.fn(), show: jest.fn() };
      
      await logic.connectLoopback({ host: 'host', port: 1234, username: 'user', password: 'pass' });
      
      // Should not call guacamole frame in loopback mode
      expect(mockUIStore.guacamoleFrame.start).not.toHaveBeenCalled();
    });
  });


  describe('updateVoiceHandler callbacks', () => {
    it('should update talking state on voice start', () => {
      mockUserStore.thisUser = { talking: { value: 'off' } };
      
      // Capture the callbacks passed to updateVoiceHandler
      mockVoiceStore.updateVoiceHandler = jest.fn((client, onStart, onEnd) => {
        // Call the onStart callback
        onStart();
      });
      
      logic.updateVoiceHandler();
      
      expect(mockUserStore.thisUser.talking.value).toBe('on');
    });

    it('should update talking state on voice end', () => {
      mockUserStore.thisUser = { talking: { value: 'on' } };
      
      // Capture the callbacks passed to updateVoiceHandler
      mockVoiceStore.updateVoiceHandler = jest.fn((client, onStart, onEnd) => {
        // Call the onEnd callback
        onEnd();
      });
      
      logic.updateVoiceHandler();
      
      expect(mockUserStore.thisUser.talking.value).toBe('off');
    });

    it('should reset loopback frequency on voice end in loopback mode', () => {
      mockUserStore.thisUser = { talking: { value: 'on' } };
      mockVoiceStore.isLoopbackMode = true;
      mockVoiceStore.loopbackDominantFrequency = 440;
      
      // Capture the callbacks passed to updateVoiceHandler
      mockVoiceStore.updateVoiceHandler = jest.fn((client, onStart, onEnd) => {
        // Call the onEnd callback
        onEnd();
      });
      
      logic.updateVoiceHandler();
      
      expect(mockVoiceStore.loopbackDominantFrequency).toBe(0);
    });
  });
});
