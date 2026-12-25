import type { QueryClient } from "@tanstack/react-query";
import { Image } from "expo-image";
import {
  DOWNLOAD_RECORD_KEY_PREFIX,
  DOWNLOAD_REQUEST_KEY_PREFIX,
  DOWNLOAD_STORE_INDEX_KEY,
  DOWNLOAD_STORE_KEY_PREFIX,
  DOWNLOAD_VIDEO_CARRIED_KEY,
  DOWNLOAD_VIDEO_SETTLED_KEY,
  LEGACY_DOWNLOADS_KEY,
} from "@/constants/Downloads";
import { clearMmkv } from "@/test-utils/mmkv";
import { clearAllCache } from "@/utils/clearAllCache";
import { storage } from "@/utils/mmkv";

const mockDeleted: string[] = [];
jest.mock("expo-file-system", () => ({
  Paths: { cache: "cache" },
  Directory: class {
    exists = true;
    name: string;
    constructor(_parent: string, name: string) {
      this.name = name;
    }
    async delete() {
      mockDeleted.push(this.name);
    }
  },
}));
jest.mock("expo-image", () => ({
  Image: { clearDiskCache: jest.fn(), clearMemoryCache: jest.fn() },
}));
const mockClearAudio = jest.fn();
jest.mock("@/providers/AudioStorage", () => ({
  clearCache: () => mockClearAudio(),
}));
const mockClearTopShelf = jest.fn();
jest.mock("@/utils/topshelf/cache", () => ({
  clearTopShelfCacheSafely: () => mockClearTopShelf(),
}));

// What the app cannot get back from the server, or that decides what it does at
// the next launch.
const KEPT = [
  "settings",
  "serverUrl",
  "token",
  "user",
  "deviceId",
  "previousServers",
  "hasAskedForNotificationPermission",
  "hasShownIntro",
  "multiAccountMigrated",
  "selectedTVServer",
  "storageSchemaVersion",
  "STREAMYFIN_PLUGIN_SETTINGS",
  "STREAMYFIN_PLUGIN_APPLIED_DEFAULTS",
  "SEERR_USER",
  "SEERR_COOKIES",
  "custom_headers_config_seerr",
  "hiddenLibraryOrigins",
  "seriesTrackMemory.v1",
  "INACTIVITY_LAST_ACTIVITY",
  "sortByPreference",
  // Without its entry a download's files stay on the disk with nothing to delete
  // them, and without the carry-over's mark the deleted ones come back.
  LEGACY_DOWNLOADS_KEY,
  "downloads.pending.v1.json",
  DOWNLOAD_STORE_INDEX_KEY,
  DOWNLOAD_VIDEO_CARRIED_KEY,
  DOWNLOAD_VIDEO_SETTLED_KEY,
  `${DOWNLOAD_RECORD_KEY_PREFIX}item.source`,
  `${DOWNLOAD_REQUEST_KEY_PREFIX}movie:item`,
  `${DOWNLOAD_STORE_KEY_PREFIX}added later`,
  "offlineProgressPending",
  "audio_storage.v1.json",
  "audiobooks.progress.v1",
  "logs",
];

const CACHED = [
  "REACT_QUERY_OFFLINE_CACHE",
  "downloadedSubtitles.json",
  "autoBitrateMeasures",
  "https://jellyfin.example.com/a.jpg-primary",
  "https://jellyfin.example.com/a.jpg-text",
];

describe("clearing all the cache of a TV", () => {
  const clear = async (keys: string[]) => {
    for (const key of keys) storage.set(key, "x");
    const resetQueries = jest.fn();
    await clearAllCache({ resetQueries } as unknown as QueryClient);
    return resetQueries;
  };

  beforeEach(() => {
    clearMmkv();
    jest.clearAllMocks();
    mockDeleted.length = 0;
  });

  it("drops every cache", async () => {
    const resetQueries = await clear(CACHED);

    expect([...storage.getAllKeys()]).toEqual([]);
    expect(resetQueries).toHaveBeenCalledTimes(1);
    expect(Image.clearDiskCache).toHaveBeenCalledTimes(1);
    expect(Image.clearMemoryCache).toHaveBeenCalledTimes(1);
    expect(mockClearAudio).toHaveBeenCalledTimes(1);
    expect(mockClearTopShelf).toHaveBeenCalledTimes(1);
    expect(mockDeleted).toHaveLength(2);
  });

  it.each(KEPT)("keeps %s", async (key) => {
    await clear([key]);

    expect(storage.getString(key)).toBe("x");
  });

  it("keeps a key it does not know", async () => {
    await clear(["a key added later"]);

    expect(storage.getString("a key added later")).toBe("x");
  });
});
