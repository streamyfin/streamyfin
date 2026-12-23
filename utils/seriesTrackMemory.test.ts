import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client";
import { clearMmkv, fillDisk } from "@/test-utils/mmkv";
import { writeErrorLog } from "@/utils/log";
import type { TrackMenuRow } from "@/utils/subtitles/trackMenu";
import {
  getSeriesTrackMemory,
  rememberSeriesTrackFromRow,
} from "./seriesTrackMemory";

jest.mock("@/utils/log", () => ({
  writeErrorLog: jest.fn(),
  writeInfoLog: jest.fn(),
}));

const episode = { Id: "e1", Type: "Episode", SeriesId: "s1" } as BaseItemDto;
const on = { rememberAudioSelections: true, rememberSubtitleSelections: true };

const row = (patch: Partial<TrackMenuRow>): TrackMenuRow => ({
  index: 1,
  label: "row",
  selected: false,
  kind: "server",
  requiresReload: false,
  ...patch,
});

beforeEach(clearMmkv);

describe("rememberSeriesTrackFromRow", () => {
  test("stores the language carried on the row", () => {
    // The language travels with the row precisely so this never has to consult
    // a stream list that may have been refetched since the menu was built.
    rememberSeriesTrackFromRow({
      item: episode,
      kind: "subtitle",
      row: row({ language: "swe" }),
      settings: on,
    });
    expect(getSeriesTrackMemory("s1")?.subtitleLang).toBe("swe");
  });

  // A forced track and a full one share a language: the next episode can only
  // pick the same kind if the memory says which one it was.
  test.each([
    [true, true],
    [undefined, false],
  ])("stores whether the subtitle row was forced (%s)", (forced, stored) => {
    rememberSeriesTrackFromRow({
      item: episode,
      kind: "subtitle",
      row: row({ language: "fra", forced }),
      settings: on,
    });
    expect(getSeriesTrackMemory("s1")?.subtitleForced).toBe(stored);
  });

  test("stores an explicit off", () => {
    rememberSeriesTrackFromRow({
      item: episode,
      kind: "subtitle",
      row: row({ kind: "off", index: -1 }),
      settings: on,
    });
    expect(getSeriesTrackMemory("s1")?.subtitleLang).toBe("off");
  });

  test("ignores a sidecar — it has no server-side identity", () => {
    rememberSeriesTrackFromRow({
      item: episode,
      kind: "subtitle",
      row: row({ kind: "sidecar", language: "swe" }),
      settings: on,
    });
    expect(getSeriesTrackMemory("s1")).toBeUndefined();
  });

  test("ignores a burned-in row — it is inert", () => {
    // This row's press does nothing, so it must not rewrite the preference.
    rememberSeriesTrackFromRow({
      item: episode,
      kind: "subtitle",
      row: row({ kind: "burnedIn", language: "tur" }),
      settings: on,
    });
    expect(getSeriesTrackMemory("s1")).toBeUndefined();
  });

  test("stores nothing when the stream had no language", () => {
    rememberSeriesTrackFromRow({
      item: episode,
      kind: "audio",
      row: row({ language: undefined }),
      settings: on,
    });
    expect(getSeriesTrackMemory("s1")).toBeUndefined();
  });

  test("respects the per-kind toggle", () => {
    rememberSeriesTrackFromRow({
      item: episode,
      kind: "audio",
      row: row({ language: "jpn" }),
      settings: { rememberAudioSelections: false },
    });
    expect(getSeriesTrackMemory("s1")).toBeUndefined();
  });

  test("only remembers for episodes", () => {
    rememberSeriesTrackFromRow({
      item: { Id: "m1", Type: "Movie" } as BaseItemDto,
      kind: "audio",
      row: row({ language: "eng" }),
      settings: on,
    });
    expect(getSeriesTrackMemory("s1")).toBeUndefined();
  });

  test("keeps audio and subtitle preferences independent", () => {
    rememberSeriesTrackFromRow({
      item: episode,
      kind: "audio",
      row: row({ language: "jpn" }),
      settings: on,
    });
    rememberSeriesTrackFromRow({
      item: episode,
      kind: "subtitle",
      row: row({ language: "eng" }),
      settings: on,
    });
    expect(getSeriesTrackMemory("s1")).toMatchObject({
      audioLang: "jpn",
      subtitleLang: "eng",
    });
  });

  // The pick is remembered before the player changes track: an error here kept
  // the track from changing.
  test("lets a pick through when the disk is too full to remember it", () => {
    const pick = (language: string) =>
      rememberSeriesTrackFromRow({
        item: episode,
        kind: "audio",
        row: row({ language }),
        settings: on,
      });
    pick("jpn");
    const disk = fillDisk();

    expect(() => pick("eng")).not.toThrow();
    expect(() => pick("fra")).not.toThrow();
    expect(getSeriesTrackMemory("s1")?.audioLang).toBe("jpn");
    expect(writeErrorLog).toHaveBeenCalledTimes(1);

    disk.freeSpace();
    pick("fra");
    expect(getSeriesTrackMemory("s1")?.audioLang).toBe("fra");
  });
});
