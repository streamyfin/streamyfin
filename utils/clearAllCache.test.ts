import type { QueryClient } from "@tanstack/react-query";
import { Image } from "expo-image";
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
  "downloads.v2.json",
  "custom_headers_config_seerr",
];

describe("clearing all the cache of a TV", () => {
  it("keeps the session, the settings and the custom headers, and drops the rest", async () => {
    clearMmkv();
    const dropped = [
      "REACT_QUERY_OFFLINE_CACHE",
      "downloadedSubtitles.json",
      "https://jellyfin.example.com/a.jpg-primary",
    ];
    for (const key of [...KEPT, ...dropped]) storage.set(key, "x");
    const resetQueries = jest.fn();

    await clearAllCache({ resetQueries } as unknown as QueryClient);

    expect([...storage.getAllKeys()].sort()).toEqual([...KEPT].sort());
    expect(resetQueries).toHaveBeenCalledTimes(1);
    expect(Image.clearDiskCache).toHaveBeenCalledTimes(1);
    expect(Image.clearMemoryCache).toHaveBeenCalledTimes(1);
    expect(mockClearAudio).toHaveBeenCalledTimes(1);
    expect(mockClearTopShelf).toHaveBeenCalledTimes(1);
    expect(mockDeleted).toHaveLength(2);
  });
});
