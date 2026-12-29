import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { renderHook } from "@testing-library/react-native";
import type { TabBarLibrary } from "@/utils/library/tabBarLibrary";
import { useTabBarLibrarySheet } from "./useTabBarLibrarySheet";

let mockPinned: TabBarLibrary | null = null;
let mockLocked = false;
const mockUpdateSettings = jest.fn();
jest.mock("@/utils/atoms/settings", () => ({
  useSettings: () => ({
    settings: { tabBarLibrary: mockPinned },
    updateSettings: mockUpdateSettings,
    pluginSettings: { tabBarLibrary: { locked: mockLocked } },
  }),
}));
const mockShow = jest.fn();
jest.mock("@/hooks/useActionSheet", () => ({
  useActionSheet: () => ({ showActionSheetWithOptions: mockShow }),
}));

const MUSIC: BaseItemDto = {
  Id: "music-1",
  Name: "Music",
  Type: "CollectionFolder",
  CollectionType: "music",
  ServerId: "server-a",
  ImageTags: { Primary: "tag" },
};

/** Opens the sheet of the music library and picks the row at `index`. */
const pick = async (index: number) => {
  const { result } = await renderHook(() => useTabBarLibrarySheet(MUSIC));
  result.current?.();
  const [options, onSelect] = mockShow.mock.calls[0];
  onSelect(index);
  return options.options as string[];
};

beforeEach(() => {
  mockPinned = null;
  mockLocked = false;
});

describe("useTabBarLibrarySheet", () => {
  test("gives the library the tab, keeping only what the tab is drawn from", async () => {
    expect(await pick(0)).toEqual([
      "library.options.show_in_tab_bar",
      "common.cancel",
    ]);
    const { ImageTags, ...kept } = MUSIC;
    expect(mockUpdateSettings).toHaveBeenCalledWith({ tabBarLibrary: kept });
  });

  test("takes the tab back from the library that has it", async () => {
    mockPinned = { Id: "music-1" };
    expect((await pick(0))[0]).toBe("library.options.remove_from_tab_bar");
    expect(mockUpdateSettings).toHaveBeenCalledWith({ tabBarLibrary: null });
  });

  test("replaces the library that had the tab", async () => {
    mockPinned = { Id: "books-1" };
    expect((await pick(0))[0]).toBe("library.options.show_in_tab_bar");
  });

  test("has no sheet while an administrator holds the tab", async () => {
    mockLocked = true;
    const { result } = await renderHook(() => useTabBarLibrarySheet(MUSIC));
    expect(result.current).toBeUndefined();
  });

  test("Cancel changes nothing", async () => {
    await pick(1);
    expect(mockUpdateSettings).not.toHaveBeenCalled();
  });
});
