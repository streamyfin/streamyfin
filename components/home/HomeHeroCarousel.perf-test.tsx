import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { act, fireEvent, screen } from "@testing-library/react-native";
import { getDefaultStore } from "jotai";
import { useState } from "react";
import { Button } from "react-native";
import { measureRenders } from "reassure";
import { HomeHeroCarousel } from "@/components/home/HomeHeroCarousel";
import { JELLYFIN_TICKS_PER_SECOND } from "@/constants/Jellyfin";
import { apiAtom } from "@/providers/JellyfinProvider";
import type { makeApi } from "@/test-utils/jellyfinApi";
import { resetPerfRunState } from "@/test-utils/perfRun";
import { createPerfWrapper } from "@/test-utils/queryWrapper";

// The impact runs on a native module; the gesture already happened.
jest.mock("expo-haptics", () => ({
  ImpactFeedbackStyle: { Light: "light", Medium: "medium", Heavy: "heavy" },
  NotificationFeedbackType: {
    Success: "success",
    Warning: "warning",
    Error: "error",
  },
  impactAsync: () => {},
  notificationAsync: () => {},
  selectionAsync: () => {},
}));

const api = getDefaultStore().get(apiAtom) as ReturnType<typeof makeApi>;

// The response bodies below feed the dedup path deliberately: `movie-0` is
// returned by both resume and latest, and the whole `series-a` show turns up
// as a resume episode, a next-up episode, and a recently-added season.
const RESUME: BaseItemDto[] = [
  {
    Id: "movie-0",
    Name: "Resumed Movie",
    Type: "Movie",
    UserData: { PlayedPercentage: 42, Key: "movie-0" },
    ProductionYear: 2021,
    RunTimeTicks: 90 * 60 * JELLYFIN_TICKS_PER_SECOND,
  },
  {
    Id: "episode-resume-1",
    Name: "Episode Resumed",
    Type: "Episode",
    SeriesName: "Series A",
    SeriesId: "series-a",
    ParentIndexNumber: 1,
    IndexNumber: 4,
    UserData: { PlayedPercentage: 10, Key: "episode-resume-1" },
  },
  {
    Id: "movie-8",
    Name: "Second Resumed Movie",
    Type: "Movie",
    ProductionYear: 2019,
  },
];

const NEXT_UP: BaseItemDto[] = [
  {
    Id: "episode-nextup-1",
    Name: "Next Up Episode",
    Type: "Episode",
    SeriesName: "Series A",
    SeriesId: "series-a",
    ParentIndexNumber: 1,
    IndexNumber: 5,
  },
  {
    Id: "episode-nextup-2",
    Name: "Another Next Up",
    Type: "Episode",
    SeriesName: "Series B",
    SeriesId: "series-b",
    ParentIndexNumber: 2,
    IndexNumber: 1,
  },
];

const LATEST_MOVIES: BaseItemDto[] = Array.from({ length: 12 }, (_, index) => ({
  Id: `movie-${index}`,
  Name: `Latest Movie ${index}`,
  Type: "Movie",
  ProductionYear: 2024,
  RunTimeTicks: 100 * 60 * JELLYFIN_TICKS_PER_SECOND,
}));

const LATEST_TV: BaseItemDto[] = [
  {
    Id: "season-series-a",
    Name: "Season 1",
    Type: "Season",
    SeriesName: "Series A",
    SeriesId: "series-a",
  },
  ...Array.from(
    { length: 10 },
    (_, index): BaseItemDto => ({
      Id: `series-${index}`,
      Name: `Latest Series ${index}`,
      Type: "Series",
      ProductionYear: 2023,
    }),
  ),
];

const stubServer = () => {
  api.mock.reset();
  api.mock
    .onGet(/\/UserItems\/Resume/)
    .reply(200, { Items: RESUME, TotalRecordCount: RESUME.length });
  api.mock
    .onGet(/\/Shows\/NextUp/)
    .reply(200, { Items: NEXT_UP, TotalRecordCount: NEXT_UP.length });
  api.mock
    .onGet(/\/Items\/Latest/)
    .reply((config) => [
      200,
      config.url?.includes("includeItemTypes=Movie")
        ? LATEST_MOVIES
        : LATEST_TV,
    ]);
};

/**
 * A plain parent that re-renders the hero when asked, so the scenario can
 * measure what a parent render costs on top of the carousel's own updates.
 */
const Driver = () => {
  const [tick, setTick] = useState(0);
  return (
    <>
      <Button
        testID='parent-rerender'
        title={`tick ${tick}`}
        onPress={() => setTick((v) => v + 1)}
      />
      <HomeHeroCarousel />
    </>
  );
};

const heroView = () => screen.getByTestId("hero-carousel");

const heroItems = () =>
  (heroView().props.items ?? []) as { id: string; label: string }[];

const filterSections = () =>
  (heroView().props.filterSections ?? []) as {
    options: { key: string; enabled: boolean }[];
  }[];

const optionEnabled = (key: string) =>
  filterSections()
    .flatMap((section) => section.options)
    .find((option) => option.key === key)?.enabled;

beforeEach(() => {
  stubServer();
});

describe("HomeHeroCarousel Performance", () => {
  test("resolves all sections, dedupes slides, and answers filter toggles", async () => {
    const { Wrapper } = createPerfWrapper();

    await measureRenders(<Driver />, {
      wrapper: Wrapper,
      beforeEach: resetPerfRunState,
      scenario: async () => {
        // All four sources resolved, deduped and apportioned to ten slides.
        // The view mounts immediately with a loading skeleton until entries land.
        for (let i = 0; i < 10; i++) {
          if (
            screen.queryByTestId("hero-carousel") &&
            heroItems().length === 10
          ) {
            break;
          }
          await act(async () => {
            await jest.advanceTimersByTimeAsync(100);
          });
        }
        expect(heroItems()).toHaveLength(10);
        expect(new Set(heroItems().map((item) => item.id)).size).toBe(10);

        // Parent re-renders: entries and the built slides are memoized.
        for (let i = 0; i < 3; i++) {
          await act(async () => {
            await fireEvent.press(screen.getByTestId("parent-rerender"));
          });
        }

        // Hide next-up: the query key changes, the share moves to the groups
        // left standing, and the request for it is not made again.
        await act(async () => {
          heroView().props.onFilterToggle({
            nativeEvent: { key: "section:nextUp" },
          });
        });
        await act(async () => {
          await jest.advanceTimersByTimeAsync(100);
        });
        expect(optionEnabled("section:nextUp")).toBe(false);
        expect(heroItems().length).toBeGreaterThan(0);

        // Hiding movies moves the recently-added share onto TV entirely.
        await act(async () => {
          heroView().props.onFilterToggle({
            nativeEvent: { key: "media:movie" },
          });
        });
        await act(async () => {
          await jest.advanceTimersByTimeAsync(100);
        });
        expect(optionEnabled("media:movie")).toBe(false);
      },
    });
  });
});
