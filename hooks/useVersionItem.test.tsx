import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react-native";
import { createStore, Provider as JotaiProvider } from "jotai";
import { useVersionItem, useVersionItemState } from "./useVersionItem";

let mockServerVersion = "12.0.0";
let mockOffline = false;
let mockServerInfo: () => Promise<{ data: { Version: string } }>;
const mockGetItem = jest.fn();

jest.mock("@/providers/JellyfinProvider", () => {
  const { atom } = jest.requireActual("jotai");
  return {
    apiAtom: atom({ basePath: "http://server" }),
    userAtom: atom({ Id: "user-1" }),
  };
});
jest.mock("@/providers/OfflineModeProvider", () => ({
  useOfflineMode: () => mockOffline,
}));
jest.mock("@jellyfin/sdk/lib/utils/api", () => ({
  getSystemApi: () => ({
    getPublicSystemInfo: () => mockServerInfo(),
  }),
  getLibraryApi: () => ({ getItem: mockGetItem }),
}));

const primary: BaseItemDto = {
  Id: "primary",
  Type: "Movie",
  UserData: { Key: "", PlaybackPositionTicks: 100, Played: false },
};
const alternate: BaseItemDto = {
  Id: "alt",
  Type: "Movie",
  UserData: { Key: "", PlaybackPositionTicks: 900, Played: false },
};

const versions = [{ Id: "primary" }, { Id: "alt" }];

const render = async (mediaSourceId: string) => {
  const client = new QueryClient({
    defaultOptions: {
      queries: { gcTime: Number.POSITIVE_INFINITY, retry: false },
    },
  });
  const { result } = await renderHook(
    () => useVersionItem(primary, versions, mediaSourceId),
    {
      wrapper: ({ children }: { children: React.ReactNode }) => (
        <QueryClientProvider client={client}>
          <JotaiProvider store={createStore()}>{children}</JotaiProvider>
        </QueryClientProvider>
      ),
    },
  );
  return { result, client };
};

beforeEach(() => {
  mockServerVersion = "12.0.0";
  mockOffline = false;
  mockServerInfo = async () => ({ data: { Version: mockServerVersion } });
  mockGetItem.mockReset();
  mockGetItem.mockResolvedValue({ data: alternate });
});

test("reads the selected version's UserData on Jellyfin 12", async () => {
  const { result } = await render("alt");
  // The primary item stands in until the version item arrives.
  expect(result.current).toBe(primary);
  await waitFor(() => expect(result.current).toEqual(alternate));
  expect(mockGetItem).toHaveBeenCalledWith({ itemId: "alt", userId: "user-1" });
});

// Until the version item is in, the primary's resume point stands in for it.
// Pressing Play in that moment started the alternate cut at a position that
// belongs to another version, so the page has to know it is still waiting.
test("says the version item is on its way, and when it has arrived", async () => {
  let deliver: (response: { data: BaseItemDto }) => void = () => {};
  mockGetItem.mockReturnValue(
    new Promise((resolve) => {
      deliver = resolve;
    }),
  );
  const client = new QueryClient({
    defaultOptions: {
      queries: { gcTime: Number.POSITIVE_INFINITY, retry: false },
    },
  });
  const { result } = await renderHook(
    () => useVersionItemState(primary, versions, "alt"),
    {
      wrapper: ({ children }: { children: React.ReactNode }) => (
        <QueryClientProvider client={client}>
          <JotaiProvider store={createStore()}>{children}</JotaiProvider>
        </QueryClientProvider>
      ),
    },
  );

  // Asked for by now: the wait for the server's version is over.
  await waitFor(() => expect(mockGetItem).toHaveBeenCalled());
  expect(result.current).toEqual({ versionItem: primary, isPending: true });

  await act(async () => deliver({ data: alternate }));

  await waitFor(() => expect(result.current.isPending).toBe(false));
  expect(result.current.versionItem).toEqual(alternate);
});

test("is not waiting when the primary version is selected", async () => {
  const { result } = await renderHook(
    () => useVersionItemState(primary, versions, "primary"),
    {
      wrapper: ({ children }: { children: React.ReactNode }) => (
        <QueryClientProvider
          client={
            new QueryClient({
              defaultOptions: {
                queries: { gcTime: Number.POSITIVE_INFINITY, retry: false },
              },
            })
          }
        >
          <JotaiProvider store={createStore()}>{children}</JotaiProvider>
        </QueryClientProvider>
      ),
    },
  );
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  expect(result.current).toEqual({ versionItem: primary, isPending: false });
  expect(mockGetItem).not.toHaveBeenCalled();
});

describe("before the server has said its version", () => {
  const renderState = async (mediaSourceId: string) => {
    const client = new QueryClient({
      defaultOptions: {
        queries: { gcTime: Number.POSITIVE_INFINITY, retry: false },
      },
    });
    const { result } = await renderHook(
      () => useVersionItemState(primary, versions, mediaSourceId),
      {
        wrapper: ({ children }: { children: React.ReactNode }) => (
          <QueryClientProvider client={client}>
            <JotaiProvider store={createStore()}>{children}</JotaiProvider>
          </QueryClientProvider>
        ),
      },
    );
    return result;
  };

  // Whether the version has a resume point of its own is not known yet.
  test("waits with another version selected, then has its item", async () => {
    let answer = () => {};
    mockServerInfo = () =>
      new Promise((resolve) => {
        answer = () => resolve({ data: { Version: "12.0.0" } });
      });
    const result = await renderState("alt");
    expect(result.current).toEqual({ versionItem: primary, isPending: true });

    await act(async () => answer());
    await waitFor(() =>
      expect(result.current).toEqual({
        versionItem: alternate,
        isPending: false,
      }),
    );
  });

  test("does not wait with the primary version selected", async () => {
    mockServerInfo = () => new Promise(() => {});
    const result = await renderState("primary");
    expect(result.current).toEqual({ versionItem: primary, isPending: false });
  });

  test("stops waiting when the server does not say", async () => {
    mockServerInfo = async () => {
      throw new Error("no answer");
    };
    const result = await renderState("alt");
    await waitFor(() => expect(result.current.isPending).toBe(false));
    expect(result.current.versionItem).toBe(primary);
  });
});

// The player's request for the server's version can hang when the network is
// gone, and a download has the item's own state whatever the answer.
test("offline, does not wait for the server's version", async () => {
  mockOffline = true;
  const client = new QueryClient({
    defaultOptions: {
      queries: { gcTime: Number.POSITIVE_INFINITY, retry: false },
    },
  });
  void client.prefetchQuery({
    queryKey: ["jellyfin", "serverInfo"],
    queryFn: () => new Promise(() => {}),
  });
  const { result } = await renderHook(
    () => useVersionItemState(primary, versions, "alt"),
    {
      wrapper: ({ children }: { children: React.ReactNode }) => (
        <QueryClientProvider client={client}>
          <JotaiProvider store={createStore()}>{children}</JotaiProvider>
        </QueryClientProvider>
      ),
    },
  );
  expect(client.isFetching({ queryKey: ["jellyfin", "serverInfo"] })).toBe(1);
  expect(result.current).toEqual({ versionItem: primary, isPending: false });
});

// A failed request is not a wait: Play must not stay locked behind it. The
// primary's resume point is another cut's, so this one starts from the top.
test("starts a version from the top when its item cannot be fetched", async () => {
  mockGetItem.mockRejectedValue(new Error("offline"));
  const client = new QueryClient({
    defaultOptions: {
      queries: { gcTime: Number.POSITIVE_INFINITY, retry: false },
    },
  });
  const { result } = await renderHook(
    () => useVersionItemState(primary, versions, "alt"),
    {
      wrapper: ({ children }: { children: React.ReactNode }) => (
        <QueryClientProvider client={client}>
          <JotaiProvider store={createStore()}>{children}</JotaiProvider>
        </QueryClientProvider>
      ),
    },
  );

  await waitFor(() => expect(mockGetItem).toHaveBeenCalled());
  await waitFor(() => expect(result.current.isPending).toBe(false));
  expect(result.current.versionItem).toEqual({
    ...primary,
    UserData: {
      ...primary.UserData,
      PlaybackPositionTicks: 0,
      PlayedPercentage: 0,
    },
  });
});

test("keeps the item's own UserData before Jellyfin 12", async () => {
  mockServerVersion = "10.11.0";
  const { result, client } = await render("alt");
  // Until the version has arrived: before that the hook asks for nothing
  // either, which would pass without the gate being tried at all.
  await waitFor(() =>
    expect(client.getQueryData(["jellyfin", "serverInfo"])).toMatchObject({
      Version: "10.11.0",
    }),
  );
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(result.current).toBe(primary);
  expect(mockGetItem).not.toHaveBeenCalled();
});

test("the played toggle's optimistic update reaches the version item", async () => {
  // useMarkAsPlayed patches every ["item", id] query; the version item lives
  // under that prefix so the toggle shows at once.
  const { result, client } = await render("alt");
  await waitFor(() => expect(result.current).toEqual(alternate));
  await act(async () => {
    client.setQueriesData<BaseItemDto>({ queryKey: ["item", "alt"] }, (old) =>
      old
        ? { ...old, UserData: { Key: "", ...old.UserData, Played: true } }
        : old,
    );
  });
  await waitFor(() => expect(result.current?.UserData?.Played).toBe(true));
});
