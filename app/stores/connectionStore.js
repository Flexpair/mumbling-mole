import { defineStore } from 'pinia';
import { ref, shallowRef, computed, toRaw } from 'vue';
import { translate } from '../localize';
import { buildWebSocketUrl } from '../utils/websocket-url';

export const useConnectionStore = defineStore('connection', () => {
  const logger = globalThis.mumbleLog || console.log;
  
  // Lazy-loaded connector - only created when first connection is made
  let _connector = null;
  let connectorInitialization = null;
  const connector = shallowRef(null);
  const client = shallowRef(null);
  let connectionGeneration = 0;
  let connectionController = null;

  class SupersededConnectionAttemptError extends Error {
    constructor() {
      super('Connection attempt superseded');
      this.name = 'SupersededConnectionAttemptError';
      this.code = 'CONNECTION_ATTEMPT_SUPERSEDED';
    }
  }
  
  /**
   * Get or create the WorkerBasedMumbleConnector (lazy initialization)
   * This delays loading the 1.2MB worker.js until actually needed
   */
  async function getConnector() {
    if (!_connector) {
      connectorInitialization ??= import('../worker-client')
        .then(({ default: WorkerBasedMumbleConnector }) => {
          _connector = new WorkerBasedMumbleConnector();
          connector.value = _connector;
          return _connector;
        })
        .catch(error => {
          connectorInitialization = null;
          throw error;
        });
      await connectorInitialization;
    }
    return _connector;
  }
  
  // Connection parameters (reactive)
  const remoteHost = ref(null);
  const remotePort = ref(null);
  
  /**
   * Get current client instance
   * @returns {object|null} client instance
   */
  function getClient() {
    return client.value;
  }
  
  /**
   * Connect to Mumble server via WebSocket
   * @param {object} options - Connection options
   * @param {string} options.host - Server hostname
   * @param {string|number} options.port - Server port. Can be a number (e.g., 64738) or a string in the format "port/path" (e.g., "443/murmur" or "443/ws").
   * @param {string} options.username - Username
   * @param {string} options.password - Password
   * @param {Array} [options.tokens=[]] - Access tokens
   * @param {string|null} [options.accessToken=null] - Identity access token for the authenticated WebSocket tunnel
   * @returns {Promise<MumbleClient>} Connected client instance
   */
  async function connect({ host, port, username, password, tokens = [], accessToken = null }) {
    connectionController?.abort();
    const controller = new AbortController();
    connectionController = controller;
    const generation = ++connectionGeneration;

    // Disconnect existing client before creating new connection
    if (client.value) {
      client.value.disconnect();
      client.value = null;
    }
    
    remoteHost.value = host;
    remotePort.value = port;

    logger(translate('logentry.connecting'), host);

    try {
      const secure = globalThis.location?.protocol === 'https:' ? true : undefined;
      const wsUrl = buildWebSocketUrl(host, port, secure);
      
      // Lazy-load connector on first connection
      const conn = await getConnector();

      const newClient = await conn.connect(wsUrl, {
        username: username,
        password: password,
        tokens: toRaw(tokens),
        accessToken,
      }, {
        signal: controller.signal,
      });

      if (generation !== connectionGeneration) {
        newClient.disconnect();
        throw new SupersededConnectionAttemptError();
      }

      client.value = newClient;
      connectionController = null;

      logger(translate('logentry.connected'));

      return newClient;
    } catch (err) {
      if (connectionController === controller) {
        connectionController = null;
      }
      if (controller.signal.aborted && generation !== connectionGeneration) {
        throw new SupersededConnectionAttemptError();
      }
      if (err?.code !== 'CONNECTION_ATTEMPT_SUPERSEDED') {
        logger(translate('logentry.connection_failed'), err);
      }
      throw err;
    }
  }
  
  /**
   * Disconnect from current server
   */
  function disconnect() {
    connectionController?.abort();
    connectionController = null;
    connectionGeneration += 1;
    if (client.value) {
      client.value.disconnect();
      client.value = null;
    }
    remoteHost.value = null;
    remotePort.value = null;
  }
  
  /**
   * Register channel with UI state
   * @param {object} channel - Channel object from mumble-client
   */
  function registerChannel(channel) {
    if (channel.__ui) {
      return;
    }
    
    channel.__ui = {
      model: channel,
      name: ref(channel.name),
    };
  }

  // Return store API
  return {
    // State
    connector,
    remoteHost,
    remotePort,
    client,
    
    // Computed
    isConnected: computed(() => client.value !== null),
    
    // Methods
    getClient,
    connect,
    disconnect,
    registerChannel,
  };
});
