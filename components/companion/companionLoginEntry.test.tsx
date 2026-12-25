import { fireEvent, render, screen } from "@testing-library/react-native";
import { Platform } from "react-native";
import Settings from "@/app/(auth)/(tabs)/(more)/settings";

const mockPush = jest.fn();
jest.mock("@/hooks/useAppRouter", () => ({
  __esModule: true,
  default: () => ({ push: mockPush }),
}));
jest.mock("@/providers/JellyfinProvider", () => {
  const { atom } = jest.requireActual("jotai");
  return {
    userAtom: atom({ Id: "user-1", Name: "Ada" }),
    useJellyfin: () => ({ logout: jest.fn() }),
  };
});
// The other sections of the screen have nothing to do with the entry.
jest.mock("@/components/common/HeaderButton", () => ({
  HeaderButton: () => null,
}));
jest.mock("@/components/settings/QuickConnect", () => ({
  QuickConnect: () => null,
}));
jest.mock("@/components/settings/UserInfo", () => ({ UserInfo: () => null }));
// The Notifications row asks the server's plugin first: here no plugin
// answers, as on a server whose plugin does not serve the routes.
jest.mock("@/hooks/useMyNotifications", () => ({
  useMyNotifications: () => ({ supported: false, mine: undefined }),
}));
jest.mock("@/providers/SyncPlayProvider", () => ({
  useSyncPlay: () => ({ available: false }),
}));

describe("Settings, Log in on TV", () => {
  // The entry was hidden on iOS while pairing went through a UDP broadcast.
  // Quick Connect needs no local network access, so an iPhone gets it too.
  test("offers to log in on a TV from an iPhone", async () => {
    expect(Platform.OS).toBe("ios");
    await render(<Settings />);

    await fireEvent.press(screen.getByText("pairing.pair_with_phone"));
    expect(mockPush).toHaveBeenCalledWith(
      "/(auth)/(tabs)/(more)/companion-login",
    );
  });
});

// Until the settings home is drawn from the layout, it leads to each page.
describe("Settings, the pages", () => {
  it.each([
    ["home.settings.pages.home", "/settings/home/page"],
    ["home.settings.pages.interface", "/settings/interface/page"],
    ["home.settings.pages.downloads", "/settings/downloads/page"],
    ["home.settings.network.title", "/settings/network/page"],
    ["home.settings.pages.integrations", "/settings/integrations/page"],
    ["home.settings.pages.storage", "/settings/storage/page"],
    ["home.settings.pages.logs", "/settings/logs/page"],
    ["home.settings.pages.about", "/settings/about/page"],
  ])("leads to %s", async (title, route) => {
    await render(<Settings />);

    await fireEvent.press(screen.getByText(title));

    expect(mockPush).toHaveBeenCalledWith(route);
  });

  it("keeps none of what those pages took", async () => {
    await render(<Settings />);

    for (const gone of [
      "home.settings.appearance.title",
      "home.settings.intro.title",
      "home.settings.languages.title",
      "home.settings.plugins.plugins_title",
      "home.settings.storage.music_cache_title",
      "home.settings.storage.delete_all_downloaded_files",
    ]) {
      expect([gone, screen.queryByText(gone)]).toEqual([gone, null]);
    }
  });
});
