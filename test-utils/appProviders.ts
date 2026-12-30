/**
 * Doubles for the app providers a screen reads but a scenario does not
 * measure. A spec mocks the provider with one of these, so the line still shows
 * what it replaced.
 */
export const networkStatusModule = {
  useNetworkStatus: () => ({
    isConnected: true,
    serverConnected: true,
    loading: false,
    retryCheck: () => {},
  }),
};

export const globalModalModule = {
  useGlobalModal: () => ({
    showModal: () => {},
    hideModal: () => {},
    isVisible: false,
  }),
};

export const downloadModule = {
  useDownload: () => ({
    downloadedItems: [],
    processes: [],
    getDownloadedItems: () => [],
    getDownloadedItemById: () => undefined,
    cleanCacheDirectory: async () => {},
  }),
};
