import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client";
import {
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react-native";
import { createStore, Provider as JotaiProvider } from "jotai";
import { Platform, type ViewProps } from "react-native";
import { TV_CHANNEL_GRID_PAGE_SIZE } from "@/constants/TVSizes";
import { usePlayMedia } from "@/hooks/usePlayMedia";
import { apiAtom } from "@/providers/JellyfinProvider";
import { makeApi } from "@/test-utils/jellyfinApi";
import { requestTVFocus } from "@/utils/requestTVFocus";
import { TVChannelsGrid } from "./TVChannelsGrid";

jest.mock("@/providers/JellyfinProvider", () =>
  jest
    .requireActual("@/test-utils/jellyfinProvider")
    .makeJellyfinAtomsModule(null, { Id: "user-1" }),
);
jest.mock("@/hooks/usePlayMedia", () => ({ usePlayMedia: jest.fn() }));
jest.mock("@/providers/InactivityProvider", () => ({
  useInactivity: () => ({ resetInactivityTimer: () => {} }),
}));
jest.mock("@/utils/requestTVFocus", () => ({
  requestTVFocus: jest.fn(),
}));

const renderChannelsGrid = async (
  api: ReturnType<typeof makeApi>,
  playMedia = jest.fn().mockResolvedValue(true),
) => {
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

  return { client, playMedia };
};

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
  const { playMedia } = await renderChannelsGrid(api);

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

const firstPage = {
  Items: [{ Id: "channel-1", Name: "Cached channel", Type: "TvChannel" }],
  TotalRecordCount: TV_CHANNEL_GRID_PAGE_SIZE * 3,
};

test("keeps paging controls available when a new page fails to load", async () => {
  const api = makeApi();
  const requests: number[] = [];
  let finishRetry!: (response: [number]) => void;
  api.mock.onGet(/\/LiveTv\/Channels\?/).reply(({ url }) => {
    const start = Number(
      new URL(url!, api.basePath).searchParams.get("startIndex"),
    );
    requests.push(start);
    if (requests.length === 3) {
      return new Promise<[number]>((resolve) => {
        finishRetry = resolve;
      });
    }
    return start === 0 ? [200, firstPage] : [503];
  });
  await renderChannelsGrid(api);
  await screen.findByText("Cached channel");

  await fireEvent.press(screen.getByText("live_tv.next"));
  await screen.findByText("home.retry");
  expect(screen.queryByText("Cached channel")).toBeNull();
  expect(screen.getByText("live_tv.next")).toBeOnTheScreen();

  const retry = screen.getByRole("button", { name: "home.retry" });
  await fireEvent.press(retry);
  expect(screen.getByRole("button", { name: "home.retry" })).toBe(retry);
  await screen.findByRole("progressbar", { busy: true });
  await fireEvent.press(retry);
  expect(requests).toHaveLength(3);
  await act(async () => finishRetry([503]));
  await waitFor(() =>
    expect(screen.queryByRole("progressbar", { busy: true })).toBeNull(),
  );
  expect(screen.getByRole("button", { name: "home.retry" })).toBe(retry);
  await fireEvent.press(screen.getByText("live_tv.previous"));

  await screen.findByText("Cached channel");
  expect(requests).toEqual([
    0,
    TV_CHANNEL_GRID_PAGE_SIZE,
    TV_CHANNEL_GRID_PAGE_SIZE,
  ]);
  expect(screen.queryByText("home.retry")).toBeNull();
});

test("keeps a cached page visible and playable when a background refresh fails", async () => {
  const api = makeApi();
  const channels = api.mock.onGet(/\/LiveTv\/Channels\?/);
  channels.replyOnce(200, firstPage);
  channels.reply(503);
  const { client, playMedia } = await renderChannelsGrid(api);
  await screen.findByText("Cached channel");

  await act(async () => {
    await client.invalidateQueries({ queryKey: ["livetv", "channels-grid"] });
  });

  await screen.findByText("live_tv.channels_refresh_failed");
  expect(screen.queryByText("home.retry")).toBeNull();
  await fireEvent.press(screen.getByText("Cached channel"));
  expect(playMedia).toHaveBeenCalledWith(
    { itemId: "channel-1", offline: false },
    { item: expect.objectContaining({ Id: "channel-1" }) },
  );
});

test("takes a paging press while the next page is still loading", async () => {
  const api = makeApi();
  const channels = api.mock.onGet(/\/LiveTv\/Channels\?/);
  channels.replyOnce(200, firstPage);
  channels.reply(() => new Promise(() => {}));
  await renderChannelsGrid(api);
  await screen.findByText("Cached channel");

  await fireEvent.press(screen.getByText("live_tv.next"));
  expect(screen.queryByText("Cached channel")).toBeNull();
  await fireEvent.press(screen.getByText("live_tv.previous"));

  await screen.findByText("Cached channel");
});

test("goes back to the last page when the lineup shrinks, and asks for it again", async () => {
  const api = makeApi();
  const requests: number[] = [];
  api.mock.onGet(/\/LiveTv\/Channels\?/).reply(({ url }) => {
    const start = Number(
      new URL(url!, api.basePath).searchParams.get("startIndex"),
    );
    requests.push(start);
    if (requests.length === 1) return [200, firstPage];
    return [
      200,
      { Items: start === 0 ? firstPage.Items : [], TotalRecordCount: 1 },
    ];
  });
  await renderChannelsGrid(api);
  await screen.findByText("Cached channel");

  await fireEvent.press(screen.getByText("live_tv.next"));

  await screen.findByText("Cached channel");
  expect(screen.queryByText("live_tv.no_channels")).toBeNull();
  // The cached first page still counts three pages.
  await waitFor(() =>
    expect(requests).toEqual([0, TV_CHANNEL_GRID_PAGE_SIZE, 0]),
  );
});

test("drops the cached channels when a later page says the lineup is empty", async () => {
  const api = makeApi();
  const channels = api.mock.onGet(/\/LiveTv\/Channels\?/);
  channels.replyOnce(200, firstPage);
  channels.reply(200, { Items: [], TotalRecordCount: 0 });
  await renderChannelsGrid(api);
  await screen.findByText("Cached channel");

  await fireEvent.press(screen.getByText("live_tv.next"));

  await screen.findByText("live_tv.no_channels");
  await waitFor(() => expect(api.mock.history.get).toHaveLength(3));
  await waitFor(() => expect(screen.queryByText("Cached channel")).toBeNull());
  expect(screen.getByText("home.retry")).toBeOnTheScreen();
});

describe("a page cached as empty, once the lineup has grown again", () => {
  afterEach(() => onlineManager.setOnline(true));

  const growLineupAgain = async () => {
    const api = makeApi();
    const server = { pages: 2, down: false };
    api.mock.onGet(/\/LiveTv\/Channels\?/).reply(({ url }) => {
      if (server.down) return [503];
      const start = Number(
        new URL(url!, api.basePath).searchParams.get("startIndex"),
      );
      const page = start / TV_CHANNEL_GRID_PAGE_SIZE + 1;
      const Name = `Page ${page}, lineup of ${server.pages}`;
      return [
        200,
        {
          Items:
            page <= server.pages ? [{ Id: Name, Name, Type: "TvChannel" }] : [],
          TotalRecordCount: server.pages * TV_CHANNEL_GRID_PAGE_SIZE,
        },
      ];
    });
    const { client } = await renderChannelsGrid(api);
    await screen.findByText("Page 1, lineup of 2");
    server.pages = 1;
    await fireEvent.press(screen.getByText("live_tv.next"));
    await screen.findByText("Page 1, lineup of 1");

    server.pages = 2;
    // Only the page on screen: the empty one stays in the cache as it was.
    await act(async () => {
      await client.refetchQueries({
        queryKey: ["livetv", "channels-grid"],
        type: "active",
      });
    });
    await screen.findByText("Page 1, lineup of 2");
    return { client, server };
  };

  test("opens", async () => {
    await growLineupAgain();

    await fireEvent.press(screen.getByText("live_tv.next"));

    await screen.findByText("Page 2, lineup of 2");
  });

  test("stays with Retry when its request fails", async () => {
    const { server } = await growLineupAgain();
    server.down = true;

    await fireEvent.press(screen.getByText("live_tv.next"));

    await screen.findByText("live_tv.channels_refresh_failed");
    expect(screen.getByText("live_tv.no_channels")).toBeOnTheScreen();
    server.down = false;
    await fireEvent.press(screen.getByText("home.retry"));
    await screen.findByText("Page 2, lineup of 2");
  });

  test("stays while its request waits for the network", async () => {
    const { client, server } = await growLineupAgain();
    // As in the app: a first try even offline, the next one once back online.
    client.setDefaultOptions({
      queries: { networkMode: "offlineFirst", retry: 1, retryDelay: 0 },
    });
    server.down = true;
    onlineManager.setOnline(false);

    await fireEvent.press(screen.getByText("live_tv.next"));

    await waitFor(() =>
      expect(client.getQueryCache().findAll({ fetchStatus: "paused" })).toEqual(
        [expect.objectContaining({ queryKey: expect.arrayContaining([2]) })],
      ),
    );
    expect(screen.getByText("live_tv.no_channels")).toBeOnTheScreen();
    server.down = false;
    await act(async () => onlineManager.setOnline(true));
    await screen.findByText("Page 2, lineup of 2");
  });

  test("gives way to the last page when the lineup is short again", async () => {
    const { server } = await growLineupAgain();
    server.pages = 1;

    await fireEvent.press(screen.getByText("live_tv.next"));

    await screen.findByText("Page 1, lineup of 1");
  });
});

// Android TV focuses the first tab, which opens, when the focused button goes.
test("keeps the paging row when the lineup shrinks to one page", async () => {
  const api = makeApi();
  const channels = api.mock.onGet(/\/LiveTv\/Channels\?/);
  channels.replyOnce(200, firstPage);
  channels.reply(200, {
    Items: [{ Id: "channel-1", Name: "Only channel", Type: "TvChannel" }],
    TotalRecordCount: 1,
  });
  const { client } = await renderChannelsGrid(api);
  await screen.findByText("Cached channel");
  const next = screen.getByText("live_tv.next");

  await act(async () => {
    await client.invalidateQueries({ queryKey: ["livetv", "channels-grid"] });
  });

  await screen.findByText("Only channel");
  expect(screen.getByText("live_tv.next")).toBe(next);
  await fireEvent.press(next);
  expect(screen.getByText("Only channel")).toBeOnTheScreen();
});

// The controls that ask the native side for the focus.
const focusSeekers = () =>
  screen.container.queryAll((view) => view.props.hasTVPreferredFocus === true);

// Android TV cannot give the focus back once the whole grid is gone.
describe("when the grid goes", () => {
  beforeEach(() => jest.replaceProperty(Platform, "OS", "android"));

  const openLastPage = async (nextTotal: number) => {
    const api = makeApi();
    const channels = api.mock.onGet(/\/LiveTv\/Channels\?/);
    channels.replyOnce(200, firstPage);
    channels.replyOnce(200, {
      Items: [{ Id: "channel-25", Name: "Last page", Type: "TvChannel" }],
      TotalRecordCount: TV_CHANNEL_GRID_PAGE_SIZE + 1,
    });
    channels.reply(({ url }) => {
      const isFirstPage = url!.includes("startIndex=0");
      const Items = isFirstPage && nextTotal > 0 ? firstPage.Items : [];
      return [200, { Items, TotalRecordCount: nextTotal }];
    });
    const { client } = await renderChannelsGrid(api);
    await screen.findByText("Cached channel");
    await fireEvent.press(screen.getByText("live_tv.next"));
    const card = await screen.findByText("Last page");
    const refresh = () =>
      act(async () => {
        await client.invalidateQueries({
          queryKey: ["livetv", "channels-grid"],
        });
      });
    return { card, refresh };
  };

  test("the paging row takes the focus of a card on a page that is gone", async () => {
    const { card, refresh } = await openLastPage(1);
    await fireEvent(card, "focusCapture");
    expect(focusSeekers()).toEqual([]);

    await refresh();

    await waitFor(() => expect(screen.queryByText("Last page")).toBeNull());
    const [taker, ...others] = focusSeekers();
    expect(others).toEqual([]);
    const previous = within(taker).getByText("live_tv.previous");
    await fireEvent(previous, "focusCapture");
    expect(focusSeekers()).toEqual([]);
  });

  test("Retry takes the focus of a card when the lineup empties", async () => {
    const api = makeApi();
    const channels = api.mock.onGet(/\/LiveTv\/Channels\?/);
    channels.replyOnce(200, { ...firstPage, TotalRecordCount: 1 });
    channels.reply(200, { Items: [], TotalRecordCount: 0 });
    const { client } = await renderChannelsGrid(api);
    await fireEvent(await screen.findByText("Cached channel"), "focusCapture");

    await act(async () => {
      await client.invalidateQueries({ queryKey: ["livetv", "channels-grid"] });
    });

    await screen.findByText("home.retry");
    const [taker, ...others] = focusSeekers();
    expect(others).toEqual([]);
    expect(within(taker).getByText("home.retry")).toBeOnTheScreen();
  });

  test("nothing takes the focus when no card had it", async () => {
    const { refresh } = await openLastPage(0);

    await refresh();

    await screen.findByText("home.retry");
    expect(focusSeekers()).toEqual([]);
  });
});

test("shows no paging row for a lineup of one page", async () => {
  const api = makeApi();
  api.mock
    .onGet(/\/LiveTv\/Channels\?/)
    .reply(200, { ...firstPage, TotalRecordCount: 1 });
  await renderChannelsGrid(api);

  await screen.findByText("Cached channel");
  expect(screen.queryByText("live_tv.next")).toBeNull();
});

test("offers Retry on an empty page after the focus has left it", async () => {
  const api = makeApi();
  const channels = api.mock.onGet(/\/LiveTv\/Channels\?/);
  channels.replyOnce(200, firstPage);
  channels.replyOnce(503);
  channels.reply(200, { ...firstPage, Items: [] });
  await renderChannelsGrid(api);
  await screen.findByText("Cached channel");
  await fireEvent.press(screen.getByText("live_tv.next"));
  const retry = await screen.findByRole("button", { name: "home.retry" });
  await fireEvent(retry, "focus");
  await fireEvent.press(retry);
  await screen.findByText("live_tv.no_channels");

  await fireEvent(retry, "blur");
  expect(screen.getByRole("button", { name: "home.retry" })).toBe(retry);

  await fireEvent.press(screen.getByText("live_tv.previous"));
  await screen.findByText("Cached channel");
  expect(screen.queryByText("home.retry")).toBeNull();
  await fireEvent.press(screen.getByText("live_tv.next"));
  await screen.findByRole("button", { name: "home.retry" });
  expect(screen.getByText("live_tv.no_channels")).toBeOnTheScreen();
});

test("keeps Retry usable when the retried page comes back empty", async () => {
  const api = makeApi();
  const channels = api.mock.onGet(/\/LiveTv\/Channels\?/);
  channels.replyOnce(503);
  channels.replyOnce(200, { Items: [], TotalRecordCount: 0 });
  channels.reply(200, firstPage);
  await renderChannelsGrid(api);
  const retry = await screen.findByRole("button", { name: "home.retry" });
  await fireEvent(retry, "focus");
  await fireEvent.press(retry);
  await screen.findByText("live_tv.no_channels");
  expect(screen.getByRole("button", { name: "home.retry" })).toBe(retry);
  expect(requestTVFocus).not.toHaveBeenCalled();

  await fireEvent.press(retry);

  await screen.findByText("Cached channel");
  await waitFor(() => expect(requestTVFocus).toHaveBeenCalledTimes(1));
});

// A reconnection refetches on its own: a focused Retry must not just go.
test.each([
  ["an empty page", 200, { Items: [], TotalRecordCount: 0 }],
  ["a failed page", 503, undefined],
])(
  "hands Retry focus over when %s recovers without a press",
  async (_, status, body) => {
    const api = makeApi();
    const channels = api.mock.onGet(/\/LiveTv\/Channels\?/);
    channels.replyOnce(status, body);
    channels.reply(200, firstPage);
    const { client } = await renderChannelsGrid(api);
    const retry = await screen.findByRole("button", { name: "home.retry" });
    await fireEvent(retry, "focus");

    await act(async () => {
      await client.invalidateQueries({ queryKey: ["livetv", "channels-grid"] });
    });

    await screen.findByText("Cached channel");
    expect(screen.getByRole("button", { name: "home.retry" })).toBe(retry);
    await waitFor(() => expect(requestTVFocus).toHaveBeenCalledTimes(1));

    await fireEvent(retry, "blur");
    expect(screen.queryByRole("button", { name: "home.retry" })).toBeNull();
  },
);

test("hands Retry focus to the first card after recovery", async () => {
  const api = makeApi();
  const channels = api.mock.onGet(/\/LiveTv\/Channels\?/);
  channels.replyOnce(200, firstPage);
  channels.replyOnce(503);
  const response = {
    Items: [
      { Id: "channel-25", Name: "First retried channel", Type: "TvChannel" },
      { Id: "channel-26", Name: "Second retried channel", Type: "TvChannel" },
    ] satisfies BaseItemDto[],
    TotalRecordCount: firstPage.TotalRecordCount,
  };
  let finishRetry!: (value: [number, typeof response]) => void;
  channels.reply(
    () =>
      new Promise((resolve) => {
        finishRetry = resolve;
      }),
  );
  await renderChannelsGrid(api);
  await screen.findByText("Cached channel");
  await fireEvent.press(screen.getByText("live_tv.next"));
  const retry = await screen.findByRole("button", { name: "home.retry" });
  await fireEvent(retry, "focus");
  await fireEvent.press(retry);
  await screen.findByRole("progressbar", { busy: true });
  expect(screen.getByRole("button", { name: "home.retry" })).toBe(retry);
  expect(requestTVFocus).not.toHaveBeenCalled();

  await act(async () => finishRetry([200, response]));
  const label = await screen.findByText("First retried channel");
  await waitFor(() => expect(requestTVFocus).toHaveBeenCalledTimes(1));
  const target = jest.mocked(requestTVFocus).mock.calls[0][0] as unknown as {
    props: ViewProps;
  };
  let focusableParent = label.parent;
  while (focusableParent && !focusableParent.props.focusable) {
    focusableParent = focusableParent.parent;
  }
  expect(focusableParent).not.toBeNull();
  expect(target.props.focusable).toBe(true);
  expect(target.props.children === focusableParent?.props.children).toBe(true);
  expect(screen.getByRole("button", { name: "home.retry" })).toBe(retry);

  await fireEvent(retry, "blur");
  expect(screen.queryByRole("button", { name: "home.retry" })).toBeNull();
  expect(label).toBeOnTheScreen();
});
