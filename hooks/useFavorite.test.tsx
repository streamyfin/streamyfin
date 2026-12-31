import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react-native";
import { createStore, Provider } from "jotai";
import type { PropsWithChildren } from "react";
import { makeApi } from "@/test-utils/jellyfinApi";
import { apiAtom, userAtom } from "@/utils/atoms/api";
import { useFavorite } from "./useFavorite";

jest.mock("@/providers/JellyfinProvider", () =>
  jest.requireActual("@/utils/atoms/api"),
);

const track = (Id: string): BaseItemDto => ({
  Id,
  UserData: { Key: Id, ItemId: Id, IsFavorite: false },
});

// A queue keeps its tracks as they were when it was made: back on one liked
// since, its old value put the heart out.
test("a track liked from the queue is still liked once back on it", async () => {
  const api = makeApi();
  api.mock.onAny().reply(200, {});
  const store = createStore();
  store.set(apiAtom, api);
  store.set(userAtom, { Id: "user-1" });
  // The default keeps a mutation, and this process, five minutes.
  const client = new QueryClient({
    defaultOptions: { mutations: { gcTime: Number.POSITIVE_INFINITY } },
  });
  const wrapper = ({ children }: PropsWithChildren) => (
    <Provider store={store}>
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    </Provider>
  );
  const { result, rerender } = await renderHook(
    ({ item }: { item: BaseItemDto }) => useFavorite(item, { shares: false }),
    { wrapper, initialProps: { item: track("a") } },
  );
  await act(async () => result.current.toggleFavorite());
  await waitFor(() => expect(result.current.isFavorite).toBe(true));

  await rerender({ item: track("b") });
  expect(result.current.isFavorite).toBe(false);
  await rerender({ item: track("a") });

  expect(result.current.isFavorite).toBe(true);
});

// Opened again from the cache, the album put its old value back in the heart.
test("an album liked on its page is liked in what that page keeps", async () => {
  const api = makeApi();
  api.mock.onAny().reply(200, {});
  const store = createStore();
  store.set(apiAtom, api);
  store.set(userAtom, { Id: "user-1" });
  const client = new QueryClient({
    defaultOptions: {
      mutations: { gcTime: Number.POSITIVE_INFINITY },
      queries: { gcTime: Number.POSITIVE_INFINITY },
    },
  });
  const key = ["music-album", "album-1", "user-1"];
  client.setQueryData(key, track("album-1"));
  const { result } = await renderHook(() => useFavorite(track("album-1")), {
    wrapper: ({ children }: PropsWithChildren) => (
      <Provider store={store}>
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      </Provider>
    ),
  });
  await act(async () => result.current.toggleFavorite());

  await waitFor(() =>
    expect(client.getQueryData<BaseItemDto>(key)?.UserData?.IsFavorite).toBe(
      true,
    ),
  );
  await waitFor(() =>
    expect(client.getQueryState(key)?.isInvalidated).toBe(true),
  );
});
