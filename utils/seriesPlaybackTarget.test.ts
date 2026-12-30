import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client";
import { getSeriesPlaybackTarget } from "./seriesPlaybackTarget";

const episode = (
  id: string,
  season: number,
  played: boolean,
  playbackPositionTicks = 0,
): BaseItemDto => ({
  Id: id,
  ParentIndexNumber: season,
  UserData: {
    Key: id,
    Played: played,
    PlaybackPositionTicks: playbackPositionTicks,
  },
});

describe("getSeriesPlaybackTarget", () => {
  test("prefers the episode currently in progress", () => {
    const target = getSeriesPlaybackTarget([
      episode("first-unplayed", 1, false),
      episode("in-progress", 3, false, 10_000),
    ]);

    expect(target?.Id).toBe("in-progress");
    expect(target?.ParentIndexNumber).toBe(3);
  });

  test("passes over a missing episode, which has no file to play", () => {
    const missing: BaseItemDto = {
      ...episode("missing", 1, false),
      LocationType: "Virtual",
    };
    expect(
      getSeriesPlaybackTarget([missing, episode("there", 1, false)])?.Id,
    ).toBe("there");
    expect(getSeriesPlaybackTarget([missing])).toBeUndefined();
  });

  test("falls back through the first unplayed and first episode", () => {
    expect(
      getSeriesPlaybackTarget([
        episode("played", 1, true),
        episode("next", 2, false),
      ])?.Id,
    ).toBe("next");
    expect(
      getSeriesPlaybackTarget([
        episode("first", 1, true),
        episode("second", 2, true),
      ])?.Id,
    ).toBe("first");
  });

  // Season 0 is sorted first, so a series with specials opened on S0 E1.
  describe("a series with specials", () => {
    test("starts at its first episode when it is new", () => {
      expect(
        getSeriesPlaybackTarget([
          episode("special", 0, false),
          episode("s1e1", 1, false),
        ])?.Id,
      ).toBe("s1e1");
    });

    test("goes on with the next episode, not with an unwatched special", () => {
      expect(
        getSeriesPlaybackTarget([
          episode("special", 0, false),
          episode("s1e1", 1, true),
          episode("s1e2", 1, false),
        ])?.Id,
      ).toBe("s1e2");
    });

    test("resumes a special in progress", () => {
      expect(
        getSeriesPlaybackTarget([
          episode("special", 0, false, 10_000),
          episode("s1e1", 1, false),
        ])?.Id,
      ).toBe("special");
    });

    test("starts over at its first episode once all is watched", () => {
      expect(
        getSeriesPlaybackTarget([
          episode("special", 0, true),
          episode("s1e1", 1, true),
        ])?.Id,
      ).toBe("s1e1");
    });

    test("starts over too when only specials are left to watch", () => {
      expect(
        getSeriesPlaybackTarget([
          episode("special", 0, false),
          episode("s1e1", 1, true),
        ])?.Id,
      ).toBe("s1e1");
    });

    test("plays its specials in order when it has nothing else", () => {
      const specials = [episode("s0e1", 0, true), episode("s0e2", 0, false)];
      expect(getSeriesPlaybackTarget(specials)?.Id).toBe("s0e2");
      expect(getSeriesPlaybackTarget([episode("s0e1", 0, true)])?.Id).toBe(
        "s0e1",
      );
    });
  });

  test("returns undefined without episodes", () => {
    expect(getSeriesPlaybackTarget([])).toBeUndefined();
  });
});
