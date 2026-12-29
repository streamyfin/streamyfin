// Perf spec for
// app/(auth)/(tabs)/(home,libraries,search,more,pinned,tv-favorites,tv-watchlists)/livetv/guide.tsx.
// It lives here rather than next to the page because Expo Router turns every
// file under app/ into a route, the same as the unit spec.
import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { act, fireEvent, screen } from "@testing-library/react-native";
import { getDefaultStore } from "jotai";
import { measureRenders } from "reassure";
import LiveTvGuidePage from "@/app/(auth)/(tabs)/(home,libraries,search,more,pinned,tv-favorites,tv-watchlists)/livetv/guide";
import { apiAtom } from "@/providers/JellyfinProvider";
import type { makeApi } from "@/test-utils/jellyfinApi";
import { resetPerfRunState } from "@/test-utils/perfRun";
import { createPerfWrapper } from "@/test-utils/queryWrapper";

// Decoding is native; the element stays so its renders count.
jest.mock(
  "@/components/common/ServerImage",
  () => jest.requireActual("@/test-utils/serverImage").serverImageModule,
);
// The long-press action sheet is a boundary: its hooks open native UI.
jest.mock("@/hooks/useItemActionSheet", () => ({
  useItemActionSheet: () => async () => {},
}));

const api = getDefaultStore().get(apiAtom) as ReturnType<typeof makeApi>;

const CHANNELS_PER_PAGE = 20;
const PAGE_COUNT = 2;
const FIXED_NOW = new Date("2026-01-15T12:00:00.000Z");

const channels = (page: number): BaseItemDto[] =>
  Array.from({ length: CHANNELS_PER_PAGE }, (_, index) => ({
    Id: `channel-${page}-${index}`,
    Name: `Channel ${(page - 1) * CHANNELS_PER_PAGE + index}`,
    Type: "TvChannel",
    ChannelNumber: `${(page - 1) * CHANNELS_PER_PAGE + index + 1}`,
  }));

const ALL_CHANNELS = Array.from({ length: PAGE_COUNT }, (_, page) =>
  channels(page + 1),
).flat();

// A few programs per channel through the hours ahead: the rows place them by
// their dates against the guide's first hour.
const programs = (channels: BaseItemDto[]): BaseItemDto[] => {
  const base = new Date();
  base.setMinutes(0, 0, 0);
  return channels.flatMap((channel) =>
    Array.from({ length: 3 }, (_, slot) => {
      const start = new Date(base.getTime() + slot * 2 * 60 * 60 * 1000);
      const end = new Date(start.getTime() + 60 * 60 * 1000);
      return {
        Id: `program-${channel.Id}-${slot}`,
        Name: `Program ${channel.Name} ${slot}`,
        ChannelId: channel.Id,
        Type: "Program",
        StartDate: start.toISOString(),
        EndDate: end.toISOString(),
      };
    }),
  );
};

const stubServer = () => {
  api.mock.reset();
  // The SDK writes the paging into the query.
  api.mock.onGet(/\/LiveTv\/Channels\?/).reply((config) => {
    const startIndex = Number(
      new URL(config.url!).searchParams.get("startIndex") ?? "0",
    );
    const page = Math.floor(startIndex / CHANNELS_PER_PAGE) + 1;
    return [
      200,
      {
        Items: channels(page),
        TotalRecordCount: CHANNELS_PER_PAGE * PAGE_COUNT,
      },
    ];
  });
  api.mock
    .onPost(/\/LiveTv\/Programs$/)
    .reply(200, { Items: programs(ALL_CHANNELS) });
};

const horizontalGuide = () => {
  const scrollables = screen.container.queryAll(
    (node) => node.props.horizontal === true,
  );
  if (scrollables.length !== 1) {
    throw new Error(`Expected 1 horizontal guide, found ${scrollables.length}`);
  }
  return scrollables[0];
};

beforeEach(() => {
  jest.setSystemTime(FIXED_NOW);
  stubServer();
});

describe("Live TV Guide (mobile)", () => {
  test("mounts a page of channels, scrolls the grid, and pages channels", async () => {
    const { Wrapper } = createPerfWrapper();

    await measureRenders(<LiveTvGuidePage />, {
      wrapper: Wrapper,
      beforeEach: () => {
        resetPerfRunState();
        jest.setSystemTime(FIXED_NOW);
      },
      scenario: async () => {
        // The first page of channels and their programs are up.
        await screen.findByText("Program Channel 0 0");
        await screen.findByText("Program Channel 19 0");

        // Drag the program grid across the hours: every tick moves the pinned
        // titles on all twenty rows.
        for (const x of [250, 500, 750, 1000]) {
          await act(async () => {
            await fireEvent.scroll(horizontalGuide(), {
              nativeEvent: {
                contentOffset: { x, y: 0 },
                contentSize: { width: 6000, height: 1400 },
                layoutMeasurement: { width: 800, height: 1400 },
              },
            });
          });
        }

        // Next page of channels: a fresh query swaps all rows.
        await act(async () => {
          await fireEvent.press(screen.getByText("Next"));
        });
        await screen.findByText("Program Channel 20 0");
      },
    });
  });
});
