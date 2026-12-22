import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { act, fireEvent, screen } from "@testing-library/react-native";
import { getDefaultStore } from "jotai";
import { measureRenders } from "reassure";
import { apiAtom } from "@/providers/JellyfinProvider";
import type { makeApi } from "@/test-utils/jellyfinApi";
import { resetPerfRunState } from "@/test-utils/perfRun";
import { createPerfWrapper } from "@/test-utils/queryWrapper";
import { TVLiveTVGuide } from "./TVLiveTVGuide";

// Launching playback reaches the player stack; a press is not what is measured.
jest.mock("@/hooks/usePlayMedia", () => ({
  usePlayMedia: () => async () => {},
}));

const api = getDefaultStore().get(apiAtom) as ReturnType<typeof makeApi>;

const CHANNELS_PER_PAGE = 20;
const PAGE_COUNT = 2;
const FIXED_NOW = new Date("2026-01-15T12:00:00.000Z");

const channels = (): BaseItemDto[] =>
  Array.from({ length: CHANNELS_PER_PAGE * PAGE_COUNT }, (_, index) => ({
    Id: `channel-${index}`,
    Name: `Channel ${index}`,
    Type: "TvChannel",
    ChannelNumber: `${index + 1}`,
  }));

const ALL_CHANNELS = channels();

const programs = (): BaseItemDto[] => {
  const base = new Date();
  base.setMinutes(0, 0, 0);
  return ALL_CHANNELS.flatMap((channel) =>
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
  api.mock
    .onGet(/\/LiveTv\/Channels\?/)
    .reply(200, { Items: ALL_CHANNELS, TotalRecordCount: ALL_CHANNELS.length });
  api.mock.onPost(/\/LiveTv\/Programs$/).reply(200, { Items: programs() });
};

beforeEach(() => {
  jest.setSystemTime(FIXED_NOW);
  stubServer();
});

describe("Live TV Guide (TV)", () => {
  test("mounts a channel page, ticks the clock, and pages channels", async () => {
    const { Wrapper } = createPerfWrapper();

    await measureRenders(<TVLiveTVGuide />, {
      wrapper: Wrapper,
      beforeEach: () => {
        resetPerfRunState();
        jest.setSystemTime(FIXED_NOW);
      },
      scenario: async () => {
        await screen.findByText("Program Channel 0 0");
        await screen.findByText("Program Channel 19 0");

        // The now-line ticks once a minute; each tick moves it on the grid.
        for (let minute = 0; minute < 3; minute++) {
          await act(async () => {
            jest.advanceTimersByTime(60 * 1000);
          });
        }

        // Next page of channels: the slice and the rows all change.
        await act(async () => {
          await fireEvent.press(screen.getByText("Next"));
        });
        await screen.findByText("Program Channel 20 0");
      },
    });
  });
});
