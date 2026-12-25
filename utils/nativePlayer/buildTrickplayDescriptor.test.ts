import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { JELLYFIN_TICKS_PER_SECOND } from "@/constants/Jellyfin";
import { makeApi } from "@/test-utils/jellyfinApi";

// The settings atoms reach the api atoms, which read expo-device.
jest.mock("@/utils/atoms/api", () => {
  const { atom } = jest.requireActual("jotai");
  return { apiAtom: atom(null), userAtom: atom(null) };
});

import { buildTrickplayDescriptor } from "./buildNativePlayerConfig";

const sheet = { Interval: 10_000, TileWidth: 10, TileHeight: 10, Height: 180 };
const item: BaseItemDto = {
  Id: "item-1",
  RunTimeTicks: 3_600 * JELLYFIN_TICKS_PER_SECOND, // 1 hour → 4 sheets
  Trickplay: {
    "item-1": { "320": { ...sheet, Width: 320 } },
    alt: { "480": { ...sheet, Width: 480 } },
  },
};

test("the native player gets the playing version's trickplay sheets", () => {
  // Trickplay is keyed by media source ID; an alternate version showed the
  // primary's thumbnails before the playing source was passed through.
  const descriptor = buildTrickplayDescriptor(item, {
    api: makeApi(),
    offline: false,
    downloadedItem: null,
    mediaSourceId: "alt",
  });

  expect(descriptor?.thumbWidth).toBe(480);
  expect(descriptor?.sheetUrls[0]).toBe(
    "https://jellyfin.example.com/Videos/item-1/Trickplay/480/0.jpg?ApiKey=SECRET_TOKEN&MediaSourceId=alt",
  );
});
