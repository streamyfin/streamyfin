import {
  DOWNLOAD_RECORD_KEY_PREFIX,
  DOWNLOAD_REQUEST_KEY_PREFIX,
  DOWNLOAD_STORE_INDEX_KEY,
  DOWNLOAD_VIDEO_CARRIED_KEY,
  LEGACY_DOWNLOADS_KEY,
} from "@/constants/Downloads";
import { survivesCacheClear } from "./cacheClear";

// Losing the mark of the carry-over would bring every deleted download back, and losing an
// entry would leave its files on the disk with nothing on screen to delete them.
it.each([
  LEGACY_DOWNLOADS_KEY,
  DOWNLOAD_STORE_INDEX_KEY,
  DOWNLOAD_VIDEO_CARRIED_KEY,
  `${DOWNLOAD_RECORD_KEY_PREFIX}item.source`,
  `${DOWNLOAD_REQUEST_KEY_PREFIX}movie:item`,
])("keeps the downloads: %s", (key) => {
  expect(survivesCacheClear(key)).toBe(true);
});

it.each(["settings", "token", "custom_headers_config_seerr"])(
  "keeps the sign-in and the settings: %s",
  (key) => {
    expect(survivesCacheClear(key)).toBe(true);
  },
);

it.each(["REACT_QUERY_OFFLINE_CACHE", "image-colors-1"])(
  "clears a cache: %s",
  (key) => {
    expect(survivesCacheClear(key)).toBe(false);
  },
);
