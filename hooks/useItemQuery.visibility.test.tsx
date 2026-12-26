import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react-native";
import { type ReactNode, useLayoutEffect } from "react";
import { AppState } from "react-native";
import { emitAppState, stubReactNative } from "@/test-utils/reactNative";
import { enterVideoSession } from "@/utils/videoSession";
import { useItemQuery, useItemQueryOptions } from "./useItemQuery";

const movieResponse = (played: boolean) => ({
  data: {
    Items: [{ Id: "movie", UserData: { Key: "movie", Played: played } }],
  },
});
const mockGetItems = jest.fn(async () => movieResponse(false));
const mockDownloadedItem = jest.fn(() => ({ item: { Id: "movie" } }));
jest.mock(
  "@/providers/JellyfinProvider",
  () =>
    jest.requireActual("@/test-utils/jellyfinProvider").jellyfinProviderModule,
);
jest.mock("@jellyfin/sdk/lib/utils/api", () => ({
  getLibraryApi: () => ({ getItems: mockGetItems }),
}));
jest.mock("@/providers/DownloadProvider", () => ({
  useDownload: () => ({ getDownloadedItemById: mockDownloadedItem }),
}));

beforeEach(() => {
  stubReactNative({ isTV: true });
  AppState.currentState = "active";
  mockGetItems.mockReset().mockResolvedValue(movieResponse(false));
  jest.useFakeTimers();
});
afterEach(() => {
  AppState.currentState = "active";
  jest.useRealTimers();
});

const setup = () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return { client, wrapper };
};

test("an activation between render and subscription enables the item read", async () => {
  const { client, wrapper } = setup();
  AppState.currentState = "background";
  const view = await renderHook(
    () => {
      const item = useItemQuery("movie");
      // The native transition precedes passive effects. There is no second
      // change event to rescue a subscriber that missed it.
      useLayoutEffect(() => {
        AppState.currentState = "active";
      }, []);
      return item.data;
    },
    { wrapper },
  );

  await waitFor(() => expect(view.result.current?.Id).toBe("movie"));
  expect(mockGetItems).toHaveBeenCalledTimes(1);
  await view.unmount();
  client.clear();
});

test.each([false, true])(
  "a five-second native video refreshes a fresh item only if invalidated (%s)",
  async (invalidate) => {
    const { client, wrapper } = setup();
    const view = await renderHook(() => useItemQuery("movie").data, {
      wrapper,
    });
    await waitFor(() =>
      expect(view.result.current?.UserData?.Played).toBe(false),
    );
    expect(mockGetItems).toHaveBeenCalledTimes(1);
    mockGetItems.mockResolvedValue(movieResponse(true));

    let close = () => {};
    try {
      await act(async () => {
        close = enterVideoSession();
      });
      await act(async () => {
        if (invalidate) await client.invalidateQueries({ queryKey: ["item"] });
        jest.advanceTimersByTime(5_000);
      });
      expect(mockGetItems).toHaveBeenCalledTimes(1);
      await act(async () => {
        close();
      });
      await act(async () => {
        jest.advanceTimersByTime(1);
      });

      expect(mockGetItems).toHaveBeenCalledTimes(invalidate ? 2 : 1);
      expect(view.result.current?.UserData?.Played).toBe(invalidate);
    } finally {
      await view.unmount();
      close();
      client.clear();
    }
  },
);

test("offline items stay readable while hidden and never poll the server", async () => {
  const { client, wrapper } = setup();
  const view = await renderHook(() => useItemQuery("movie", true), { wrapper });
  await act(async () => {
    emitAppState("background");
    jest.advanceTimersByTime(180_000);
  });
  expect(view.result.current.data?.Id).toBe("movie");
  expect(mockGetItems).not.toHaveBeenCalled();
  expect(mockDownloadedItem).toHaveBeenCalledTimes(1);
  await view.unmount();
  client.clear();
});

test("an explicit Play handoff can still fetch the full item under a video", async () => {
  const { client, wrapper } = setup();
  const close = enterVideoSession();
  const view = await renderHook(() => useItemQueryOptions("movie"), {
    wrapper,
  });
  await client.fetchQuery(view.result.current);
  expect(mockGetItems).toHaveBeenCalledTimes(1);
  close();
  await view.unmount();
  client.clear();
});
