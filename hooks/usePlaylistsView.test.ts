import { act, renderHook } from "@testing-library/react-native";
import { createStore, Provider } from "jotai";
import { createElement, type ReactNode } from "react";
import { MUSIC_PLAYLISTS_VIEW_KEY } from "@/constants/Music";
import { clearMmkv } from "@/test-utils/mmkv";
import { storage } from "@/utils/mmkv";
import { usePlaylistsView } from "./usePlaylistsView";

jest.mock(
  "react-native-mmkv",
  () => jest.requireActual("@/test-utils/mmkv").mmkvModule,
);

/** A store of its own is a fresh launch: only what was stored is left. */
const launch = () => {
  const store = createStore();
  return renderHook(() => usePlaylistsView(), {
    wrapper: ({ children }: { children: ReactNode }) =>
      createElement(Provider, { store }, children),
  });
};

beforeEach(() => clearMmkv());

describe("usePlaylistsView", () => {
  test("starts as a list, the last played first", async () => {
    const { result } = await launch();
    expect(result.current).toMatchObject({
      sort: { by: "DatePlayed", order: "Descending" },
      covers: false,
    });
  });

  test("remembers the sort and the covers for the next launch", async () => {
    const first = await launch();
    await act(() => first.result.current.update({ covers: true }));
    await act(() =>
      first.result.current.update({
        sort: { by: "Runtime", order: "Ascending" },
      }),
    );

    const next = await launch();
    expect(next.result.current).toMatchObject({
      sort: { by: "Runtime", order: "Ascending" },
      covers: true,
    });
  });

  test.each([
    ["a sort it does not know", '{"sort":{"by":"Mood","order":"Ascending"}}'],
    ["a direction it does not know", '{"sort":{"by":"Runtime","order":"Up"}}'],
    ["something that is not JSON", "{"],
  ])("falls back to the default on %s", async (_name, stored) => {
    storage.set(MUSIC_PLAYLISTS_VIEW_KEY, stored);
    const { result } = await launch();
    expect(result.current.sort).toEqual({
      by: "DatePlayed",
      order: "Descending",
    });
  });
});
