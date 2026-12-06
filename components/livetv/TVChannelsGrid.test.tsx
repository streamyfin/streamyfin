import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react-native";
import { createStore, Provider as JotaiProvider } from "jotai";
import { TV_CHANNEL_GRID_PAGE_SIZE } from "@/constants/TVSizes";
import { usePlayMedia } from "@/hooks/usePlayMedia";
import { apiAtom } from "@/providers/JellyfinProvider";
import { makeApi } from "@/test-utils/jellyfinApi";
import { TVChannelsGrid } from "./TVChannelsGrid";

jest.mock("@/providers/JellyfinProvider", () =>
  jest
    .requireActual("@/test-utils/jellyfinProvider")
    .makeJellyfinAtomsModule(null, { Id: "user-1" }),
);
jest.mock("@/hooks/usePlayMedia", () => ({ usePlayMedia: jest.fn() }));
jest.mock("@/components/tv/hooks/useTVFocusAnimation", () => ({
  useTVFocusAnimation: () => ({
    focused: false,
    handleFocus: jest.fn(),
    handleBlur: jest.fn(),
    animatedStyle: {},
  }),
}));

test("requests and mounts only the selected page of a large channel lineup", async () => {
  const api = makeApi();
  const total = 4_000;
  const requests: Array<{ start: number; limit: number }> = [];
  api.mock.onGet(/\/LiveTv\/Channels\?/).reply(({ url }) => {
    const params = new URL(url!, api.basePath).searchParams;
    const start = Number(params.get("startIndex"));
    const limit = Number(params.get("limit") ?? total);
    requests.push({ start, limit });
    return [
      200,
      {
        Items: Array.from(
          { length: Math.min(limit, total - start) },
          (_, i) => ({
            Id: `channel-${start + i}`,
            Name: `Fixture channel ${start + i}`,
            ChannelNumber: start + i === 0 ? "1993" : undefined,
            Type: "TvChannel",
          }),
        ),
        TotalRecordCount: total,
      },
    ];
  });
  const playMedia = jest.fn().mockResolvedValue(true);
  jest.mocked(usePlayMedia).mockReturnValue(playMedia);
  const store = createStore();
  store.set(apiAtom, api);
  const client = new QueryClient({
    defaultOptions: {
      queries: { gcTime: Number.POSITIVE_INFINITY, retry: false },
    },
  });

  await render(
    <QueryClientProvider client={client}>
      <JotaiProvider store={store}>
        <TVChannelsGrid />
      </JotaiProvider>
    </QueryClientProvider>,
  );

  await screen.findByText("Fixture channel 0");
  expect(requests).toEqual([{ start: 0, limit: TV_CHANNEL_GRID_PAGE_SIZE }]);
  expect(screen.getAllByText(/^Fixture channel /)).toHaveLength(
    TV_CHANNEL_GRID_PAGE_SIZE,
  );
  expect(screen.getByText("1993")).toHaveProp("adjustsFontSizeToFit", true);
  expect(screen.getByText("1993")).toHaveProp("numberOfLines", 1);

  await fireEvent.press(screen.getByText("live_tv.next"));
  const secondPageChannel = await screen.findByText(
    `Fixture channel ${TV_CHANNEL_GRID_PAGE_SIZE}`,
  );
  expect(requests[1]).toEqual({
    start: TV_CHANNEL_GRID_PAGE_SIZE,
    limit: TV_CHANNEL_GRID_PAGE_SIZE,
  });
  expect(screen.queryByText("Fixture channel 0")).toBeNull();

  await fireEvent.press(secondPageChannel);
  expect(playMedia).toHaveBeenCalledWith(
    { itemId: `channel-${TV_CHANNEL_GRID_PAGE_SIZE}`, offline: false },
    { item: expect.objectContaining({ Type: "TvChannel" }) },
  );

  await fireEvent.press(screen.getByText("live_tv.previous"));
  await screen.findByText("Fixture channel 0");
  expect(requests).toHaveLength(2);
});
