import type { TFunction } from "i18next";
import { SETTINGS_SEARCH_MIN_LENGTH } from "@/constants/Settings";
import en from "@/translations/en.json";
import { type LayoutRow, rowsOf } from "./layout";
import { isInternal, SETTINGS_REGISTRY } from "./registry";
import { buildSearchIndex, isSearchable, searchSettings } from "./search";
import type { PlatformFamily, SettingKey } from "./types";

const lookUp = (key: string): string => {
  const text = key
    .split(".")
    .reduce<unknown>((node, part) => (node as never)?.[part], en);
  if (typeof text !== "string") throw new Error(`${key} is not in en.json`);
  return text;
};
/** English, with the texts a test words itself on top. */
const tWith = (own: Record<string, string> = {}) =>
  ((key: string, values?: Record<string, string>) =>
    (own[key] ?? lookUp(key)).replace(
      /{{(\w+)}}/g,
      (_, name) => values?.[name] ?? "",
    )) as unknown as TFunction;

const found = (
  query: string,
  { platform = "ios" as PlatformFamily, texts = {} } = {},
): LayoutRow[] =>
  searchSettings(buildSearchIndex(tWith(texts), platform), query).flatMap(
    (page) => page.entries.map((entry) => entry.row),
  );

const FRENCH = {
  "home.settings.network.title": "Réseau",
  "home.settings.other.hide_libraries":
    "Masquer les bibliothèques de l’application",
  "home.settings.quick_connect.quick_connect_title": "Connexion d'un appareil",
};

describe("the search of the settings", () => {
  it.each([
    ["without its accents", "reseau", "custom-headers"],
    ["in capitals", "RÉSEAU", "custom-headers"],
    ["with accents typed as two characters", "re\u0301seau", "custom-headers"],
    ["with a straight apostrophe", "l'application", "hiddenLibraries"],
    ["with a curly apostrophe", "l’application", "hiddenLibraries"],
    ["with a curly one for a straight one", "d’un appareil", "quick-connect"],
    ["with spaces around", "  bibliotheques  ", "hiddenLibraries"],
    [
      "with its words in another order",
      "application masquer",
      "hiddenLibraries",
    ],
  ])("finds a text typed %s", (_how, query, row) => {
    expect(found(query, { texts: FRENCH })).toContain(row);
  });

  // Titles of the Arabic, Turkish and Korean catalogues.
  const HOLD = "home.settings.gesture_controls.hold_to_speed";
  const SIZE = "home.settings.subtitles.subtitle_size";
  it.each([
    [
      "Arabic without its marks",
      "المطول",
      { [HOLD]: "الضغط المطوّل لتغيير السرعة" },
      "enableHoldToSpeed",
    ],
    [
      "Arabic with its marks",
      "المطوّل",
      { [HOLD]: "الضغط المطول لتغيير السرعة" },
      "enableHoldToSpeed",
    ],
    [
      "Turkish in small letters",
      "altyazı boyutu",
      { [SIZE]: "Altyazı Boyutu" },
      "subtitleSize",
    ],
    [
      "Turkish in capitals",
      "ALTYAZI BOYUTU",
      { [SIZE]: "Altyazı Boyutu" },
      "subtitleSize",
    ],
    [
      "Turkish with a dotted capital",
      "İNDİRME",
      { [SIZE]: "indirme" },
      "subtitleSize",
    ],
    ["Korean", "크기", { [SIZE]: "자막 크기" }, "subtitleSize"],
  ])("finds a text in %s", (_how, query, texts, row) => {
    expect(found(query, { texts })).toContain(row);
  });

  it.each([
    ["auto play", "Auto-play"],
    ["auto-play", "Auto-play"],
    ["autoplay", "Auto-play"],
    ["auto-play", "Autoplay"],
    ["auto-play", "Auto play"],
    ["dont", "Don't play"],
    ["don’t", "Don't play"],
    ["play don't", "Don't play"],
  ])("takes %s for %s", (query, title) => {
    expect(found(query, { texts: { [SIZE]: title } })).toContain(
      "subtitleSize",
    );
  });

  // Cut at its hyphen, "wi" and "fi" are in half of the texts.
  it.each(["wifi", "wi-fi", "Wi-Fi", "home network", "ssid"])(
    "finds the home networks alone by %s",
    (query) => {
      expect(found(query)).toEqual(["local-network"]);
    },
  );

  it.each(["", "   ", "s", " s ", "l'", "-", "é", "앱"])(
    "looks for nothing with %p",
    (query) => {
      expect(isSearchable(query)).toBe(false);
      expect(found(query)).toEqual([]);
    },
  );

  it("starts at the shortest length it takes", () => {
    expect(isSearchable("x".repeat(SETTINGS_SEARCH_MIN_LENGTH))).toBe(true);
  });

  it("finds nothing for words no setting has", () => {
    expect(found("zzzz")).toEqual([]);
    // Every word counts, not any of them.
    expect(found("subtitle zzzz")).toEqual([]);
  });

  it.each([
    ["its description", "TrueHD", "audioTranscodeMode"],
    ["its search words", "vibration", "disableHapticFeedback"],
    ["its group", "Streamystats", "streamyStatsMovieRecommendations"],
    ["its page", "gestures and controls", "hideVolumeSlider"],
    ["its section", "personalization", "showHeroCarousel"],
    [
      "words of its title and its page",
      "gestures brightness",
      "hideBrightnessSlider",
    ],
  ])("finds a setting by %s", (_by, query, row) => {
    expect(found(query)).toContain(row);
  });

  it("puts a title that matches before a description, then a page", () => {
    const texts = {
      "home.settings.gesture_controls.pinch_to_zoom": "Zoom",
      "home.settings.gesture_controls.hide_volume_slider_description": "Zoom",
      "home.settings.pages.gestures": "Zoom",
    };
    const rows = found("zoom", { texts });
    expect(rows.slice(0, 2)).toEqual(["enablePinchToZoom", "hideVolumeSlider"]);
    expect(rows).toContain("enableHoldToSpeed");
  });

  // "Video and audio" is half of the settings: its name alone must not bring
  // them all when some say audio themselves.
  it("brings a whole section only when nothing nearer matches", () => {
    expect(found("audio")).toContain("defaultAudioLanguage");
    expect(found("audio")).not.toContain("skipIntro");
    expect(found("video and audio")).toContain("skipIntro");
  });

  it("says where a row lives, by its page and its group", () => {
    const [page] = searchSettings(
      buildSearchIndex(tWith(), "ios"),
      "subtitle size",
    );
    expect(page.page).toBe("audio-subtitles");
    expect(page.entries[0]).toMatchObject({
      row: "subtitleSize",
      title: en.home.settings.subtitles.subtitle_size,
      pageTitle: en.home.settings.audio_subtitles.title,
      place: `${en.home.settings.audio_subtitles.title} › ${en.home.settings.subtitles.subtitle_appearance_title}`,
    });
  });

  // Three rows are titled "Custom headers": each says whose they are.
  it("tells apart the rows that share a title", () => {
    const places = searchSettings(
      buildSearchIndex(tWith(), "ios"),
      en.custom_headers.title,
    )
      .flatMap((page) => page.entries)
      .filter((entry) => entry.title === en.custom_headers.title)
      .map((entry) => entry.place);
    expect(places).toHaveLength(3);
    expect(new Set(places).size).toBe(3);
  });

  it.each(["ios", "android"] as const)(
    "holds each row of the pages of %s once, and no other",
    (platform) => {
      const rows = buildSearchIndex(tWith(), platform).map(({ row }) => row);
      const pages = (
        [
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
        ] as const
      ).flatMap((page) => rowsOf(page, platform));
      expect(rows).toEqual(pages);
    },
  );

  const keys = Object.keys(SETTINGS_REGISTRY) as SettingKey[];
  it.each(["ios", "android"] as const)(
    "leaves out the internal settings and those hidden on %s",
    (platform) => {
      const rows = new Set(
        buildSearchIndex(tWith(), platform).map(({ row }) => row),
      );
      const left = keys.filter((key) => {
        const entry = SETTINGS_REGISTRY[key];
        return isInternal(entry) || entry.platforms[platform] !== true;
      });
      expect(left.length).toBeGreaterThan(4);
      expect(left.filter((key) => rows.has(key))).toEqual([]);
    },
  );

  // The names the code gives its settings are not words of the screen.
  it("does not look into the names of the keys", () => {
    expect(found("mpvDemuxerMaxBytes")).toEqual([]);
    expect(found("openSubtitlesApiKey")).toEqual([]);
  });
});
