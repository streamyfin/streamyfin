import {
  KEYLESS_ROWS,
  pagesFor,
  rowsOf,
  SETTINGS_LAYOUT,
  settingRowKey,
} from "./layout";
import { isInternal, SETTINGS_REGISTRY } from "./registry";
import {
  type PageId,
  PLATFORM_FAMILIES,
  type PlatformFamily,
  type SettingKey,
} from "./types";

const PHONE: readonly PlatformFamily[] = ["ios", "android"];
const TV: readonly PlatformFamily[] = ["tvos", "androidtv"];

const allPages = [
  ...SETTINGS_LAYOUT.sections.flatMap((section) => section.pages),
  SETTINGS_LAYOUT.account,
];

// The setting keys a page shows on any platform of a family.
const keysOn = (page: PageId, family: readonly PlatformFamily[]) =>
  new Set(
    family.flatMap((platform) =>
      rowsOf(page, platform).flatMap((row) => {
        const key = settingRowKey(row);
        return key ? [key] : [];
      }),
    ),
  );

const displayedKeys = (Object.keys(SETTINGS_REGISTRY) as SettingKey[]).filter(
  (key) => !isInternal(SETTINGS_REGISTRY[key]),
);

describe("the settings layout", () => {
  it("lays out four sections of seventeen pages, then the account", () => {
    expect(SETTINGS_LAYOUT.sections.map((section) => section.id)).toEqual([
      "video-audio",
      "personalization",
      "connections",
      "advanced",
    ]);
    expect(allPages.map((page) => page.id)).toEqual([
      "playback",
      "gestures",
      "quality",
      "audio-subtitles",
      "segment-skip",
      "music",
      "audiobooks",
      "home",
      "interface",
      "notifications",
      "downloads",
      "network",
      "integrations",
      "video-player",
      "storage",
      "logs",
      "about",
      "account",
    ]);
  });

  it("places only rows that exist", () => {
    for (const page of allPages) {
      for (const group of page.groups) {
        for (const row of group.rows) {
          const key = settingRowKey(row);
          if (key) expect(key in SETTINGS_REGISTRY).toBe(true);
          else expect(row in KEYLESS_ROWS).toBe(true);
        }
      }
    }
  });

  describe.each(PLATFORM_FAMILIES)("on %s", (platform) => {
    const placed = pagesFor(platform).flatMap((page) =>
      rowsOf(page.id, platform).flatMap((row) => {
        const key = settingRowKey(row);
        return key ? [key] : [];
      }),
    );

    it.each(displayedKeys)("places %s once where it shows", (key) => {
      const entry = SETTINGS_REGISTRY[key];
      const shown = !isInternal(entry) && entry.platforms[platform] === true;
      expect(placed.filter((placedKey) => placedKey === key)).toHaveLength(
        shown ? 1 : 0,
      );
    });

    it("never places an internal setting", () => {
      expect(
        placed.filter((key) => isInternal(SETTINGS_REGISTRY[key])),
      ).toEqual([]);
    });
  });

  // Phone then TV, as the design counts them.
  it.each<[PageId, number, number]>([
    ["playback", 8, 5],
    ["gestures", 11, 0],
    ["quality", 6, 5],
    ["audio-subtitles", 20, 20],
    ["segment-skip", 5, 5],
    ["music", 5, 0],
    ["audiobooks", 5, 0],
    ["home", 6, 5],
    ["interface", 5, 6],
    ["notifications", 0, 0],
    ["downloads", 1, 0],
    ["network", 0, 0],
    ["integrations", 11, 11],
    ["video-player", 6, 9],
    ["storage", 0, 0],
    ["logs", 1, 1],
    ["about", 0, 0],
    ["account", 0, 1],
  ])("shows on %s %i settings on a phone and %i on a TV", (page, phone, tv) => {
    expect(keysOn(page, PHONE).size).toBe(phone);
    expect(keysOn(page, TV).size).toBe(tv);
  });

  it("shows 90 settings on a phone and 68 on a TV", () => {
    const count = (family: readonly PlatformFamily[]) =>
      new Set(allPages.flatMap((page) => [...keysOn(page.id, family)])).size;
    expect(count(PHONE)).toBe(90);
    expect(count(TV)).toBe(68);
  });

  // Twelve of the seventeen pages, then the account.
  it("keeps a page off a platform where it has nothing to show", () => {
    expect(pagesFor("tvos").map((page) => page.id)).toEqual([
      "playback",
      "quality",
      "audio-subtitles",
      "segment-skip",
      "home",
      "interface",
      "network",
      "integrations",
      "video-player",
      "storage",
      "logs",
      "about",
      "account",
    ]);
  });

  it("says why a row without a setting is hidden where it is", () => {
    for (const row of Object.values(KEYLESS_ROWS)) {
      for (const platform of PLATFORM_FAMILIES) {
        const shown = row.platforms[platform];
        expect(shown === true || shown.trim().length > 0).toBe(true);
      }
    }
  });
});
