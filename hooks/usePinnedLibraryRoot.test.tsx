import { renderHook } from "@testing-library/react-native";
import type { TabBarLibrary } from "@/utils/library/tabBarLibrary";
import { usePinnedLibraryRoot } from "./usePinnedLibraryRoot";

type Route = { name: string; params?: object };
type Stack = { key: string; stale: boolean; routes: Route[] };

let mockLibrary: TabBarLibrary | null = null;
let mockState: object;
const mockDispatch = jest.fn();
const mockNavigation = { dispatch: mockDispatch };
jest.mock("@/hooks/useTabBarLibrary", () => ({
  useTabBarLibrary: () => mockLibrary,
}));
jest.mock("expo-router", () => ({
  ...jest.requireActual("@/test-utils/expoRouterModule"),
  useNavigation: () => mockNavigation,
}));
jest.mock("expo-router/react-navigation", () => ({
  CommonActions: {
    reset: (state: object) => ({ type: "RESET", payload: state }),
  },
  useNavigationState: (select: (state: object) => unknown) => select(mockState),
}));

const MUSIC: TabBarLibrary = {
  Id: "music-1",
  Type: "CollectionFolder",
  CollectionType: "music",
};
const BOOKS: TabBarLibrary = {
  Id: "books-1",
  Type: "CollectionFolder",
  CollectionType: "books",
};
const MUSIC_ROOT = {
  name: "music/[libraryId]",
  params: { libraryId: "music-1" },
};

/** The navigator above the tabs, with this stack in the pinned one. */
const withStack = (stack?: Partial<Stack>) => {
  mockState = {
    routes: [
      {
        name: "(auth)/(tabs)",
        state: {
          routes: [
            { name: "(home)", state: { key: "home", routes: [] } },
            { name: "(pinned)", state: stack },
          ],
        },
      },
      { name: "player" },
    ],
  };
};
const stackHolds = (...routes: Route[]) =>
  withStack({ key: "pinned", stale: false, routes });

beforeEach(() => {
  mockLibrary = MUSIC;
  stackHolds({ name: "index" });
});

describe("usePinnedLibraryRoot", () => {
  test("puts the library's page at the root of the tab's own stack", async () => {
    await renderHook(() => usePinnedLibraryRoot());
    expect(mockDispatch).toHaveBeenCalledTimes(1);
    expect(mockDispatch).toHaveBeenCalledWith({
      type: "RESET",
      payload: { key: "pinned", stale: false, index: 0, routes: [MUSIC_ROOT] },
      target: "pinned",
    });
  });

  test("leaves the pages opened over the library alone", async () => {
    stackHolds(MUSIC_ROOT, { name: "music/album/[albumId]" });
    await renderHook(() => usePinnedLibraryRoot());
    expect(mockDispatch).not.toHaveBeenCalled();
  });

  test("starts over when another library takes the tab", async () => {
    stackHolds(MUSIC_ROOT, { name: "music/album/[albumId]" });
    const { rerender } = await renderHook(() => usePinnedLibraryRoot());
    mockLibrary = BOOKS;
    await rerender(undefined);
    expect(mockDispatch.mock.calls[0][0].payload.routes).toEqual([
      { name: "audiobooks/[libraryId]", params: { libraryId: "books-1" } },
    ]);
  });

  test("waits for the stack, and does nothing without a library", async () => {
    withStack(undefined);
    const { rerender } = await renderHook(() => usePinnedLibraryRoot());
    // Not filled in by its navigator: the router would drop the reset.
    withStack({ routes: [{ name: "index" }] });
    await rerender(undefined);
    expect(mockDispatch).not.toHaveBeenCalled();

    mockLibrary = null;
    stackHolds({ name: "index" });
    await rerender(undefined);
    expect(mockDispatch).not.toHaveBeenCalled();
  });
});
