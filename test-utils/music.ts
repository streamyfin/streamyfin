/**
 * Shared boundary doubles for Music/Audio performance scenarios.
 * Each spec wires the modules it needs with `jest.mock`, keeping replaced
 * boundaries explicit at the top of the scenario file.
 */

/** `@/providers/AudioStorage` double with no cached/downloaded local audio files. */
export const audioStorageModule = {
  initAudioStorage: async () => undefined,
  setMaxCacheSizeMB: () => undefined,
  getLocalPath: () => null,
  deleteTrack: async () => undefined,
  isDownloading: () => false,
  downloadTrack: async () => undefined,
  isPermanentDownloading: () => false,
  isPermanentlyDownloaded: () => false,
  isCached: () => false,
  audioStorageEvents: {
    on: () => {},
    off: () => {},
    addListener: () => ({ remove: () => {} }),
    removeListener: () => {},
  },
};

const stableWebSocketContext = {
  subscribe: () => () => {},
};

/** `@/providers/WebSocketProvider` double with a no-op subscription handle. */
export const webSocketContextModule = {
  useWebSocketContext: () => stableWebSocketContext,
};

/** `@/utils/jellyfin/audio/getAudioStreamUrl` double returning a fixed direct stream URL. */
export const audioStreamUrlModule = {
  getAudioStreamUrl: async () => ({
    url: "https://jellyfin.example.com/Audio/stream",
    sessionId: null,
    mediaSource: null,
    isTranscoding: false,
  }),
};
