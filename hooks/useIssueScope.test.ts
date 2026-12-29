import { act, renderHook } from "@testing-library/react-native";
import { useIssueScope } from "./useIssueScope";

const SEASONS = [
  { seasonNumber: 1, episodeCount: 13 },
  { seasonNumber: 2, episodeCount: 3 },
];

const values = (choices: { value: number }[]) => choices.map((c) => c.value);

describe("useIssueScope", () => {
  test("starts on all seasons, and offers those the library holds", async () => {
    const { result } = await renderHook(() =>
      useIssueScope({ seasons: SEASONS }),
    );

    expect(result.current.season).toBe(0);
    expect(result.current.episode).toBe(0);
    expect(result.current.seasonLabel).toBe("seerr.all_seasons");
    expect(values(result.current.seasonChoices)).toEqual([0, 1, 2]);
    // An episode belongs to a season: none is asked before one is chosen.
    expect(result.current.episodeLabel).toBeUndefined();
    expect(result.current.episodeChoices).toEqual([]);
  });

  test("starts on the only season there is, as Seerr's form", async () => {
    const { result } = await renderHook(() =>
      useIssueScope({ seasons: [SEASONS[1]] }),
    );

    expect(result.current.season).toBe(2);
    expect(values(result.current.seasonChoices)).toEqual([2]);
    expect(values(result.current.episodeChoices)).toEqual([0, 1, 2, 3]);
  });

  test("starts on the episode the page shows, and lets it be changed", async () => {
    const { result } = await renderHook(() =>
      useIssueScope({ seasons: SEASONS, seasonNumber: 2, episodeNumber: 3 }),
    );
    expect(result.current.season).toBe(2);
    expect(result.current.episode).toBe(3);

    await act(() => result.current.episodeChoices[0].select());
    expect(result.current.season).toBe(2);
    expect(result.current.episode).toBe(0);
    expect(result.current.episodeLabel).toBe("seerr.all_episodes");
  });

  test("drops the episode when the season changes", async () => {
    const { result } = await renderHook(() =>
      useIssueScope({ seasons: SEASONS, seasonNumber: 2, episodeNumber: 3 }),
    );

    await act(() => result.current.seasonChoices[1].select());

    expect(result.current.season).toBe(1);
    expect(result.current.episode).toBe(0);
  });

  // Jellyfin can number a season past TMDB's count, by another episode order.
  test("keeps offering the page's episode past TMDB's count", async () => {
    const { result } = await renderHook(() =>
      useIssueScope({ seasons: SEASONS, seasonNumber: 2, episodeNumber: 5 }),
    );

    expect(values(result.current.episodeChoices)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(result.current.episodeChoices[5].selected).toBe(true);
  });

  // Seerr's form cannot name a special: what the page shows is told, and sent
  // as it is.
  test("tells a special without offering another", async () => {
    const { result } = await renderHook(() =>
      useIssueScope({ seasons: SEASONS, seasonNumber: 0, episodeNumber: 5 }),
    );

    expect(result.current.season).toBe(0);
    expect(result.current.episode).toBe(5);
    expect(result.current.seasonLabel).toBe("seerr.specials");
    expect(result.current.episodeLabel).toBe("item_card.episode_number");
    expect(result.current.seasonChoices).toEqual([]);
    expect(result.current.episodeChoices).toEqual([]);
  });

  // Seerr would file it as "All seasons", or under the only season it holds.
  test.each([
    ["several seasons", SEASONS, 0],
    ["a single season", [SEASONS[0]], 1],
  ])(
    "leaves out an episode without a season, with %s",
    async (_name, seasons, season) => {
      const { result } = await renderHook(() =>
        useIssueScope({ seasons, episodeNumber: 5 }),
      );

      expect(result.current.season).toBe(season);
      expect(result.current.episode).toBe(0);
    },
  );

  // Seerr's settings and the user's rights can come after the form opened, and
  // bring a season held in 4K only.
  test.each([
    ["keeps the episode the user picked", true, 1, 3],
    ["starts on all seasons when nothing was picked", false, 0, 0],
  ])(
    "%s when another season comes in",
    async (_name, picks, season, episode) => {
      const { result, rerender } = await renderHook(
        ({ seasons }: { seasons: typeof SEASONS }) =>
          useIssueScope({ seasons }),
        { initialProps: { seasons: [SEASONS[0]] } },
      );
      if (picks) await act(() => result.current.episodeChoices[3].select());

      await rerender({ seasons: SEASONS });

      expect(result.current.season).toBe(season);
      expect(result.current.episode).toBe(episode);
    },
  );

  test("follows a season the page learns after the form mounted", async () => {
    const { result, rerender } = await renderHook(
      ({ seasonNumber }: { seasonNumber?: number }) =>
        useIssueScope({ seasons: SEASONS, seasonNumber }),
      { initialProps: {} },
    );

    await rerender({ seasonNumber: 2 });

    expect(result.current.season).toBe(2);
  });

  test("goes back to where it started", async () => {
    const { result } = await renderHook(() =>
      useIssueScope({ seasons: SEASONS, seasonNumber: 2, episodeNumber: 3 }),
    );

    await act(() => result.current.seasonChoices[0].select());
    await act(() => result.current.reset());

    expect(result.current.season).toBe(2);
    expect(result.current.episode).toBe(3);
  });
});
