import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react-native";
import type { ReactNode } from "react";
import { emitAppState, stubReactNative } from "@/test-utils/reactNative";
import { enterVideoSession } from "@/utils/videoSession";
import { useItemQuery, useItemQueryOptions } from "./useItemQuery";

const mockGetItems = jest.fn(async () => ({
  data: { Items: [{ Id: "movie" }] },
}));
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
  jest.useFakeTimers();
});
afterEach(() => jest.useRealTimers());

const setup = () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return { client, wrapper };
};

test("a native video pauses item refreshes, then reads playback invalidation immediately", async () => {
  const { client, wrapper } = setup();
  const view = await renderHook(() => useItemQuery("movie"), { wrapper });
  expect(mockGetItems).toHaveBeenCalledTimes(1);
  let close = () => {};
  await act(async () => {
    close = enterVideoSession();
  });
  await act(async () => {
    await client.invalidateQueries({ queryKey: ["item"] });
    jest.advanceTimersByTime(180_000);
  });
  expect(mockGetItems).toHaveBeenCalledTimes(1);
  await act(async () => {
    close();
  });
  expect(mockGetItems).toHaveBeenCalledTimes(2);
  await view.unmount();
  client.clear();
});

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
