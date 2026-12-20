import { defineStore } from 'pinia';
import { ref, shallowRef } from 'vue';
import { useAudioStore } from './audioStore';
import { useConnectionStore } from './connectionStore';
import { useSettingsStore } from './settingsStore';
import { translate } from '../localize';
import { debugLog } from '../utils/debug-utils';
import { initVoiceInput, createVoiceHandlerInstance } from '../composables/useVoiceHandler';
import { logger } from '../utils/logger.js';

export const useVoiceStore = defineStore('voice', () => {
  const audioStore = useAudioStore();
  const connectionStore = useConnectionStore();
  const settingsStore = useSettingsStore();

  // Voice handler instance (reactive ref)
  const voiceHandler = shallowRef(null);
  
  // Loopback mode - routes voice to server echo (target=31)
  const isLoopbackMode = ref(false);
  
  // Voice handler ready state
  const voiceHandlerReady = ref(false);
  
  // Loopback frequency analysis - tracks dominant frequency in returned audio
  const loopbackDominantFrequency = ref(0);
  let stopVoiceInput = null;

  function stopVoiceCapture() {
    stopVoiceInput?.();
    stopVoiceInput = null;
    audioStore.resetBeeper();
  }

  /**
   * Setup audio/voice for connection
   * @param {boolean} audioEnabled - Whether audio is enabled
   * @param {number} sampleRate - Current sample rate
   */
  async function setupVoiceForConnection(audioEnabled, sampleRate) {
    stopVoiceCapture();
    let attemptStopVoiceInput = null;
    let captureReady = Promise.resolve();

    if (audioEnabled) {
      const capture = initVoiceInput(
        (data) => {
          if (connectionStore.getClient()) {
            writeVoiceData(data);
          } else {
            endVoiceHandler();
          }
        },
        (err) => {
          debugLog('[VOICE]', translate('logentry.mic_init_error'), err);
        },
        () => {
          Promise.resolve()
            .then(() => audioStore.initializePersistentBeeper())
            .catch((err) => {
              debugLog('[BEEP]', 'Optional beeper initialization failed:', err);
            });
        }
      );
      attemptStopVoiceInput = capture.stop;
      captureReady = capture.ready;
      stopVoiceInput = attemptStopVoiceInput;
    } else {
      audioStore.activateAudioLock('sample-rate', { sampleRate });
      endVoiceHandler();
    }

    const playbackReady = (async () => {
      try {
        await audioStore.resumeAudioContext();

        try {
          await audioStore.loadAudioWorkletModule('playback-buffer-processor.js');
        } catch (err) {
          debugLog('[AUDIO-INIT]', 'Playback AudioWorklet pre-warm failed:', err);
        }
      } catch (error) {
        debugLog('[AUDIO-INIT]', 'AudioContext resume failed, continuing anyway:', error);
      }
    })();

    await Promise.all([captureReady, playbackReady]);

    return () => {
      attemptStopVoiceInput?.();
      if (stopVoiceInput === attemptStopVoiceInput) {
        stopVoiceInput = null;
      }
    };
  }

  /**
   * Update/recreate voice handler based on settings
   * RACE-SAFE: Ensures previous handler cleanup completes before creating new one
   * @param {object} client - Mumble client instance
   * @param {Function} onStartedTalking - Callback when user starts talking
   * @param {Function} onStoppedTalking - Callback when user stops talking
   */
  function updateVoiceHandler(client, onStartedTalking, onStoppedTalking) {
    if (!client) {
      return;
    }
    
    // Cleanup existing handler
    // Note: .end() is synchronous but we ensure null assignment before proceeding
    if (voiceHandler.value) {
      try {
        voiceHandler.value.end();
      } catch (err) {
        logger.error('[VOICE-HANDLER] Error during cleanup:', err);
      }
      voiceHandler.value = null;
    }
    
    // Reset ready state during recreation
    voiceHandlerReady.value = false;
    debugLog('[VOICE-HANDLER]', 'Recreating voice handler...');
    
    const newHandler = createVoiceHandlerInstance(
      settingsStore.voiceMode, 
      client, 
      settingsStore, 
      isLoopbackMode.value
    );

    if (!newHandler) return;
    
    voiceHandler.value = newHandler;
    
    // Connect voice handler events
    if (onStartedTalking) {
      voiceHandler.value.on('started_talking', onStartedTalking);
    }
    if (onStoppedTalking) {
      voiceHandler.value.on('stopped_talking', onStoppedTalking);
    }
    
    // Mark as ready
    voiceHandlerReady.value = true;
    debugLog('[VOICE-HANDLER]', 'Voice handler fully initialized and ready');
  }

  /**
   * Update loopback frequency display
   * @param {number} frequency - Detected dominant frequency in Hz
   */
  function updateLoopbackFrequency(frequency) {
    if (isLoopbackMode.value) {
      loopbackDominantFrequency.value = Math.round(frequency * 10) / 10;
    }
  }

  /**
   * Set mute state on voice handler
   * @param {boolean} muted - Mute state
   */
  function setMute(muted) {
    if (voiceHandler.value) {
      voiceHandler.value.setMute(muted);
    }
  }

  /**
   * Write voice data to handler
   * @param {ArrayBuffer} data - Voice data to send
   */
  function writeVoiceData(data) {
    if (voiceHandler.value) {
      voiceHandler.value.write(data);
    }
  }

  /**
   * Get current voice handler instance
   * @returns {object|null}
   */
  function getVoiceHandler() {
    return voiceHandler.value;
  }

  /**
   * End voice handler
   */
  function endVoiceHandler() {
    if (voiceHandler.value) {
      voiceHandler.value.end();
      voiceHandler.value = null;
    }
    voiceHandlerReady.value = false;
  }

  /**
   * Reset voice state
   */
  function reset() {
    stopVoiceCapture();
    endVoiceHandler();
    isLoopbackMode.value = false;
    voiceHandlerReady.value = false;
  }

  return {
    // State
    voiceHandler,
    isLoopbackMode,
    voiceHandlerReady,
    loopbackDominantFrequency,
    
    // Methods
    initVoiceInput,
    setupVoiceForConnection,
    updateVoiceHandler,
    updateLoopbackFrequency,
    setMute,
    writeVoiceData,
    getVoiceHandler,
    endVoiceHandler,
    stopVoiceCapture,
    reset
  };
});
