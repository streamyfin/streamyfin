import type {
  MediaStream,
  SubtitleDeliveryMethod,
} from "@jellyfin/sdk/lib/generated-client";
import type { Jellyfin12MediaStream } from "@/utils/jellyfin/trackLabel";
import { localSubtitleIndex, SUBTITLES_OFF } from "./subtitleIndex";
import { buildAudioMenu, buildSubtitleMenu } from "./trackMenu";

const Encode = "Encode" as SubtitleDeliveryMethod;
const Embed = "Embed" as SubtitleDeliveryMethod;
const External = "External" as SubtitleDeliveryMethod;
/** Row indexes in ascending order: the menu sorts tracks its own way. */
const indexes = (rows: { index: number }[]) =>
  rows.map((r) => r.index).sort((a, b) => a - b);

const sub = (
  index: number | undefined,
  extra: Partial<MediaStream> = {},
): MediaStream => ({
  Type: "Subtitle",
  Index: index,
  IsTextSubtitleStream: true,
  ...extra,
});

const audio = (
  index: number | undefined,
  extra: Jellyfin12MediaStream = {},
): Jellyfin12MediaStream => ({ Type: "Audio", Index: index, ...extra });

const base = { offLabel: "Off", isTranscoding: false, selectedIndex: -1 };

describe("buildSubtitleMenu", () => {
  test("drops streams with no Index instead of aliasing them to off", () => {
    // `?? -1` used to collapse these onto the "subtitles off" sentinel, which
    // then persisted "off" as the series preference for a track the user picked.
    const rows = buildSubtitleMenu(
      [sub(undefined, { DisplayTitle: "Broken" }), sub(2, { Language: "eng" })],
      base,
    );
    expect(rows.filter((r) => r.index === SUBTITLES_OFF)).toHaveLength(1);
    expect(rows.map((r) => r.index)).toEqual([SUBTITLES_OFF, 2]);
  });

  test("always leads with the off row and marks it selected when nothing is chosen", () => {
    const rows = buildSubtitleMenu([sub(0)], base);
    expect(rows[0].kind).toBe("off");
    expect(rows[0].selected).toBe(true);
  });

  // A forced original leaves out what it cannot draw, the pick with it.
  test("marks off when the source does not list the pick", () => {
    const rows = buildSubtitleMenu([sub(0)], { ...base, selectedIndex: 2 });

    expect(rows.filter((r) => r.selected).map((r) => r.kind)).toEqual(["off"]);
  });

  test("carries the stream language onto the row", () => {
    // The row is what a per-series memory write reads, so the language must
    // travel with it rather than be re-derived from a possibly-stale list.
    const rows = buildSubtitleMenu([sub(3, { Language: "swe" })], base);
    expect(rows[1].language).toBe("swe");
    expect(rows[1].kind).toBe("server");
  });

  test("carries the forced flag for the series memory", () => {
    const rows = buildSubtitleMenu([sub(3, { IsForced: true }), sub(4)], base);
    expect(rows.map((r) => r.forced)).toEqual([undefined, true, false]);
  });

  test("orders like jellyfin-web: in-container first, externals last", () => {
    const rows = buildSubtitleMenu(
      [sub(0, { IsExternal: true }), sub(1), sub(2, { IsExternal: true })],
      base,
    );
    expect(rows.map((r) => r.index)).toEqual([SUBTITLES_OFF, 1, 0, 2]);
  });

  describe("requiresReload", () => {
    const image = sub(1, { IsTextSubtitleStream: false });
    const text = sub(2, { Language: "eng" });

    test("is false when not transcoding, whatever the codec", () => {
      const rows = buildSubtitleMenu([image, text], {
        ...base,
        isTranscoding: false,
      });
      expect(rows.every((r) => !r.requiresReload)).toBe(true);
    });

    test("is set when switching TO an image sub under transcoding", () => {
      const rows = buildSubtitleMenu([image, text], {
        ...base,
        isTranscoding: true,
      });
      expect(rows.find((r) => r.index === 1)?.requiresReload).toBe(true);
      expect(rows.find((r) => r.index === 2)?.requiresReload).toBe(false);
    });

    test("is set when switching AWAY from an active image sub", () => {
      // The rule is a function of (current, target). Checking only the target
      // left the "turn this one off" case silently broken.
      const rows = buildSubtitleMenu([image, text], {
        ...base,
        isTranscoding: true,
        selectedIndex: 1,
      });
      expect(rows.find((r) => r.index === 2)?.requiresReload).toBe(true);
      expect(rows.find((r) => r.index === SUBTITLES_OFF)?.requiresReload).toBe(
        true,
      );
    });

    test("treats an Encode-delivered text sub as needing a re-process", () => {
      // The menus used to test only IsTextSubtitleStream while the resolver
      // tested DeliveryMethod, so a text sub the server chose to burn in was
      // offered as a cheap switch and failed.
      const encoded = sub(5, {
        IsTextSubtitleStream: true,
        DeliveryMethod: Encode,
      });
      const rows = buildSubtitleMenu([encoded], {
        ...base,
        isTranscoding: true,
      });
      expect(rows.find((r) => r.index === 5)?.requiresReload).toBe(true);
    });
  });

  describe("client-side sidecars", () => {
    test("appends them after the server tracks with distinct indexes", () => {
      const rows = buildSubtitleMenu([sub(0)], {
        ...base,
        localSubs: [
          { name: "Swedish.srt", filePath: "/a.srt" },
          { name: "English.srt", filePath: "/b.srt" },
        ],
      });
      const sidecars = rows.filter((r) => r.kind === "sidecar");
      expect(sidecars.map((r) => r.index)).toEqual([
        localSubtitleIndex(0),
        localSubtitleIndex(1),
      ]);
      expect(sidecars[0].localPath).toBe("/a.srt");
    });

    test("marks the active sidecar selected and no server row", () => {
      const rows = buildSubtitleMenu([sub(0)], {
        ...base,
        selectedIndex: localSubtitleIndex(1),
        localSubs: [
          { name: "a", filePath: "/a.srt" },
          { name: "b", filePath: "/b.srt" },
        ],
      });
      expect(rows.filter((r) => r.selected)).toHaveLength(1);
      expect(rows.find((r) => r.selected)?.localPath).toBe("/b.srt");
    });

    test("never marks a sidecar as needing a re-process", () => {
      // It exists only on the player handle; the server cannot re-negotiate it.
      const rows = buildSubtitleMenu([sub(0)], {
        ...base,
        isTranscoding: true,
        localSubs: [{ name: "a", filePath: "/a.srt" }],
      });
      expect(rows.find((r) => r.kind === "sidecar")?.requiresReload).toBe(
        false,
      );
    });
  });

  describe("offline transcoded downloads", () => {
    test("shows only the burned-in row when an image sub was baked in", () => {
      const rows = buildSubtitleMenu(
        [
          sub(1, { IsTextSubtitleStream: false, DisplayTitle: "Swedish" }),
          sub(2),
        ],
        { ...base, offlineTranscoded: { burnedInIndex: 1 } },
      );
      expect(rows).toHaveLength(1);
      expect(rows[0].kind).toBe("burnedIn");
      expect(rows[0].label).toBe("Swedish (burned in)");
      expect(rows[0].selected).toBe(true);
    });

    test("keeps text subs switchable and drops image subs otherwise", () => {
      const rows = buildSubtitleMenu(
        [sub(1, { IsTextSubtitleStream: false }), sub(2, { Language: "eng" })],
        { ...base, offlineTranscoded: {} },
      );
      expect(rows.map((r) => r.index)).toEqual([SUBTITLES_OFF, 2]);
    });
  });

  describe("offline downloads", () => {
    test("lists only the subtitles the download holds", () => {
      // A server file the download did not take (Encode) and a sidecar whose
      // fetch failed (its server URL kept) are not on the device: picking one
      // reopened the same file and showed nothing.
      const rows = buildSubtitleMenu(
        [
          sub(1, { DeliveryMethod: Embed }),
          sub(2, {
            DeliveryMethod: External,
            DeliveryUrl: "file:///downloads/item.eng.srt",
          }),
          sub(3, { IsExternal: true, DeliveryMethod: Encode }),
          sub(4, {
            DeliveryMethod: External,
            DeliveryUrl: "/Videos/item/source/Subtitles/4/0/Stream.srt",
          }),
          sub(5),
        ],
        { ...base, offline: true },
      );
      expect(indexes(rows)).toEqual([SUBTITLES_OFF, 1, 2, 5]);
    });

    test("says no subtitle shows when the one picked never reached the device", () => {
      const rows = buildSubtitleMenu(
        [
          sub(1, { DeliveryMethod: Embed }),
          sub(4, {
            DeliveryMethod: External,
            DeliveryUrl: "/Videos/item/source/Subtitles/4/0/Stream.srt",
          }),
        ],
        { ...base, offline: true, selectedIndex: 4 },
      );
      expect(rows.filter((r) => r.selected).map((r) => r.index)).toEqual([
        SUBTITLES_OFF,
      ]);
    });

    test("leaves Off unchecked while a client-side sidecar shows", () => {
      const rows = buildSubtitleMenu([sub(1, { DeliveryMethod: Embed })], {
        ...base,
        offline: true,
        selectedIndex: localSubtitleIndex(0),
        localSubs: [{ name: "Found online", filePath: "/tmp/a.srt" }],
      });
      expect(rows.filter((r) => r.selected).map((r) => r.index)).toEqual([
        localSubtitleIndex(0),
      ]);
    });

    test("shows a text subtitle the server burned in as the only row", () => {
      // Jellyfin 12 burns an embedded text subtitle too when the server may
      // not extract subtitles: it has no file to hand over.
      const rows = buildSubtitleMenu(
        [
          sub(2, { IsTextSubtitleStream: true, DeliveryMethod: Encode }),
          sub(3, { IsTextSubtitleStream: true, DeliveryMethod: Encode }),
        ],
        {
          ...base,
          offline: true,
          selectedIndex: 2,
          offlineTranscoded: { burnedInIndex: 2 },
        },
      );
      expect(rows.map((r) => [r.index, r.kind])).toEqual([[2, "burnedIn"]]);
    });

    test("keeps every server row when online", () => {
      const rows = buildSubtitleMenu(
        [
          sub(3, { IsExternal: true, DeliveryMethod: Encode }),
          sub(4, {
            DeliveryMethod: External,
            DeliveryUrl: "/Videos/item/source/Subtitles/4/0/Stream.srt",
          }),
        ],
        base,
      );
      expect(indexes(rows)).toEqual([SUBTITLES_OFF, 3, 4]);
    });
  });
});

describe("buildAudioMenu", () => {
  test("drops streams with no Index", () => {
    const rows = buildAudioMenu([audio(undefined), audio(1)], {
      isTranscoding: false,
      originalLabel: "Original",
    });
    expect(rows.map((r) => r.index)).toEqual([1]);
  });

  test("marks every row as needing a re-process while transcoding", () => {
    const rows = buildAudioMenu([audio(1), audio(2)], {
      isTranscoding: true,
      originalLabel: "Original",
    });
    expect(rows.every((r) => r.requiresReload)).toBe(true);
  });

  // A direct stream is the file alone, so the server has to mux an external
  // audio file in; marking it keeps a menu from checking a track mpv never had.
  test("marks an external audio track as needing a re-process on a direct stream", () => {
    const rows = buildAudioMenu([audio(1, { IsExternal: true }), audio(2)], {
      isTranscoding: false,
      originalLabel: "Original",
    });
    expect(rows.find((r) => r.index === 1)?.requiresReload).toBe(true);
    expect(rows.find((r) => r.index === 2)?.requiresReload).toBe(false);
  });

  test("offers only the downloaded track for a transcoded download", () => {
    // The other tracks are not in the file, so listing them would offer audio
    // that can never play.
    const rows = buildAudioMenu([audio(1), audio(2)], {
      isTranscoding: false,
      offlineTranscoded: true,
      selectedIndex: 2,
      originalLabel: "Original",
    });
    expect(rows.map((r) => r.index)).toEqual([2]);
    expect(rows[0].selected).toBe(true);
  });

  test("carries the language for the series memory", () => {
    const rows = buildAudioMenu([audio(1, { Language: "jpn" })], {
      isTranscoding: false,
      originalLabel: "Original",
    });
    expect(rows[0].language).toBe("jpn");
  });

  test("marks the original track, and only that one", () => {
    const rows = buildAudioMenu(
      [
        audio(1, { DisplayTitle: "English - AAC" }),
        audio(2, { DisplayTitle: "Japanese - AAC", IsOriginal: true }),
      ],
      { isTranscoding: false, originalLabel: "Original" },
    );
    expect(rows.map((r) => r.label)).toEqual([
      "English - AAC",
      "Japanese - AAC - Original",
    ]);
  });

  test("leaves a Jellyfin 12 DisplayTitle that already carries the tag as it is", () => {
    const rows = buildAudioMenu(
      [
        audio(1, {
          DisplayTitle: "Japanese - AAC - Stereo - Original",
          LocalizedOriginal: "Original",
          IsOriginal: true,
        }),
      ],
      { isTranscoding: false, originalLabel: "Original" },
    );
    expect(rows[0].label).toBe("Japanese - AAC - Stereo - Original");
  });

  test("shows the language before a long track title", () => {
    // A release name as the title pushed the language past the point where
    // the native iOS menu truncates, so every row looked the same.
    const title = "Show.S02E03.2160p.BluRay.REMUX";
    const rows = buildAudioMenu(
      [
        audio(1, {
          Title: title,
          Language: "ger",
          LocalizedLanguage: "German",
          DisplayTitle: `${title} - German - DTS`,
        }),
      ],
      { isTranscoding: false, originalLabel: "Original" },
    );
    expect(rows[0].label).toBe(`German - DTS - ${title}`);
  });

  test("hands a surface's own formatLabel the reordered DisplayTitle", () => {
    // Each surface keeps its own fallback, so the reordering has to reach the
    // DisplayTitle it reads, not only the default label.
    const rows = buildAudioMenu(
      [
        audio(1, {
          Title: "Main",
          Language: "eng",
          LocalizedLanguage: "English",
          DisplayTitle: "Main - English - AAC",
          IsOriginal: true,
        }),
        audio(2),
      ],
      {
        isTranscoding: false,
        originalLabel: "Original",
        formatLabel: (s) => s.DisplayTitle || "Unknown",
      },
    );
    expect(rows.map((r) => r.label)).toEqual([
      "English - AAC - Main - Original",
      "Unknown",
    ]);
  });

  test("tags the label a surface formats itself", () => {
    // Each surface keeps its own fallback format; the tag is applied after it,
    // so a custom formatLabel cannot drop the marker.
    const rows = buildAudioMenu([audio(1, { IsOriginal: true })], {
      isTranscoding: false,
      originalLabel: "Original",
      formatLabel: () => "Unknown",
    });
    expect(rows[0].label).toBe("Unknown - Original");
  });

  test("names the language the way Jellyfin 12 resolved it when there is no DisplayTitle", () => {
    const rows = buildAudioMenu(
      [
        audio(1, { Language: "jpn", LocalizedLanguage: "Japanese" }),
        audio(2, { Language: "eng" }),
      ],
      { isTranscoding: false, originalLabel: "Original" },
    );
    expect(rows.map((r) => r.label)).toEqual(["Japanese", "eng"]);
    // The series memory still keys on the ISO code.
    expect(rows[0].language).toBe("jpn");
  });
});

// The identity `t` of the specs answers the key.
test("a track with neither a title nor a language gets a translated name", () => {
  const { DisplayTitle: _title, Language: _language, ...bare } = sub(3);
  const [, row] = buildSubtitleMenu([bare], {
    selectedIndex: SUBTITLES_OFF,
    offLabel: "off",
    isTranscoding: false,
  });
  expect(row.label).toBe("common.track_number");
});
