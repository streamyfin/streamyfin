import * as Sentry from "@sentry/react-native";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { setStringAsync } from "expo-clipboard";
import { toast } from "sonner-native";
import { COPIED_TOKEN_LIFETIME_MS } from "@/constants/Privacy";
import { stubReactNative } from "@/test-utils/reactNative";
import { sentryScope } from "@/test-utils/sentry";
import { appRouter } from "@/test-utils/stubModules";
import * as log from "@/utils/log";
import { AccountSettingsPage } from "./AccountPage";
import { SettingsHome } from "./SettingsHome";

// The session of a signed-in user: makeApi() holds the access token below.
const TOKEN = "SECRET_TOKEN";
const mockLogout = jest.fn();
jest.mock("@/providers/JellyfinProvider", () => {
  const { makeApi } = jest.requireActual("@/test-utils/jellyfinApi");
  return {
    ...jest
      .requireActual("@/test-utils/jellyfinProvider")
      .makeJellyfinAtomsModule(makeApi(), { Id: "user-1", Name: "Ada" }),
    useJellyfin: () => ({ logout: mockLogout }),
  };
});
jest.mock(
  "@/hooks/useAppRouter",
  () => jest.requireActual("@/test-utils/stubModules").appRouterModule,
);
// The Notifications page is the server plugin's: the home asks it first.
let mockNotifications = { supported: true, mine: {} as object | undefined };
jest.mock("@/hooks/useMyNotifications", () => ({
  useMyNotifications: () => mockNotifications,
}));
jest.mock("@/providers/SyncPlayProvider", () => ({
  useSyncPlay: () => ({ available: false }),
}));
// The search has its own spec (SettingsSearch.test.tsx).
jest.mock("@/components/settings/SettingsSearch", () => ({
  SettingsSearchField: () => null,
  SettingsSearchResults: () => null,
}));
// Quick Connect has its own spec (QuickConnect.test.tsx); here it is a row.
jest.mock("@/components/settings/QuickConnect", () => ({
  QuickConnect: () => {
    const { Text } = jest.requireActual("react-native");
    return <Text>quick connect</Text>;
  },
}));
jest.mock("expo-clipboard", () => ({
  setStringAsync: jest.fn(async () => true),
}));

const PHONE_PAGES = {
  ios: [
    "playback",
    "gestures",
    "quality",
    "audio-subtitles",
    "segment-skip",
    "music",
    // After Music, as on develop and in the plugin's form (S47).
    "audiobooks",
    "home",
    "interface",
    "notifications",
    "downloads",
    "network",
    "integrations",
    "video-player",
    "storage",
    "logs",
    "about",
  ],
  // The Downloads page holds the Live Activity alone, which only an iPhone has.
  android: [
    "playback",
    "gestures",
    "quality",
    "audio-subtitles",
    "segment-skip",
    "music",
    // After Music, as on develop and in the plugin's form (S47).
    "audiobooks",
    "home",
    "interface",
    "notifications",
    "network",
    "integrations",
    "video-player",
    "storage",
    "logs",
    "about",
  ],
} as const;

const shownPages = () =>
  screen
    .queryAllByTestId(/^setting-row-page-/)
    .map((row) => String(row.props.testID).replace("setting-row-page-", ""));
// Every run of four characters of the token: a leaked start, middle or end
// gives the token away as surely as the whole of it.
const TOKEN_PIECES = Array.from({ length: TOKEN.length - 3 }, (_, at) =>
  TOKEN.slice(at, at + 4),
);
/**
 * The pieces of the token found in everything drawn, and in every call to a
 * log, a toast, Sentry or the console.
 */
const leakedPieces = () => {
  const written = JSON.stringify(
    [
      screen.toJSON(),
      ...[
        ...Object.values(log),
        toast,
        ...Object.values(toast),
        ...Object.values(Sentry),
        ...Object.values(sentryScope),
        ...consoleSpies,
      ]
        .filter(jest.isMockFunction)
        .map((fn) => fn.mock.calls),
    ],
    // An error's message and stack are not enumerable: spelled out, or an
    // error that quotes the token would stringify to {}.
    (_key, value) =>
      value instanceof Error
        ? { message: value.message, stack: value.stack, cause: value.cause }
        : value,
  );
  return TOKEN_PIECES.filter((piece) => written.includes(piece));
};

// A build that ships the clipboard's native module: the page probes for it.
const nativeModules = (
  globalThis as unknown as { expo: { modules: Record<string, unknown> } }
).expo.modules;
beforeEach(() => {
  nativeModules.ExpoClipboard = {};
});
afterAll(() => {
  delete nativeModules.ExpoClipboard;
});

// Every method of the console, trace, table and group included.
const CONSOLE_METHODS = Object.keys(console).filter(
  (name) =>
    /^[a-z]/.test(name) && typeof console[name as keyof Console] === "function",
) as (keyof Console)[];
let consoleSpies: jest.SpyInstance[] = [];
beforeEach(() => {
  stubReactNative({ OS: "ios" });
  mockNotifications = { supported: true, mine: {} };
  jest.mocked(setStringAsync).mockImplementation(async () => true);
  consoleSpies = CONSOLE_METHODS.map((name) =>
    jest.spyOn(console, name as never),
  );
});
afterEach(() => {
  jest.restoreAllMocks();
});

describe("the settings home", () => {
  it.each(["ios", "android"] as const)(
    "lists the pages of the layout on %s, in order",
    async (os) => {
      stubReactNative({ OS: os });
      await render(<SettingsHome />);

      expect(shownPages()).toEqual(PHONE_PAGES[os]);
    },
  );

  it("puts them in the four sections of the layout", async () => {
    await render(<SettingsHome />);

    expect(
      screen.getAllByRole("header").map((header) => header.props.children),
    ).toEqual([
      "home.settings.sections.video_audio",
      "home.settings.sections.personalization",
      "home.settings.sections.connections",
      "home.settings.sections.advanced",
    ]);
  });

  // An older plugin has no such screen; the row waits for its answer.
  it.each([
    ["a plugin without notifications", { supported: false, mine: {} }],
    ["a plugin that has not answered", { supported: true, mine: undefined }],
  ])("leaves Notifications out with %s", async (_case, notifications) => {
    mockNotifications = notifications;
    await render(<SettingsHome />);

    expect(shownPages()).not.toContain("notifications");
    expect(shownPages()).toHaveLength(PHONE_PAGES.ios.length - 1);
  });

  it.each(PHONE_PAGES.ios)("opens the %s page", async (page) => {
    await render(<SettingsHome />);

    await fireEvent.press(screen.getByTestId(`setting-page-${page}`));

    expect(appRouter.push).toHaveBeenCalledWith(`/settings/${page}`);
  });

  it("opens the account from the profile, with the user and the server", async () => {
    await render(<SettingsHome />);
    const hero = screen.getByRole("button", { name: "Ada" });

    expect(hero.props.accessibilityValue).toEqual({
      text: "jellyfin.example.com",
    });
    await fireEvent.press(hero);
    expect(appRouter.push).toHaveBeenCalledWith("/settings/account");
  });

  // The pages and the account took these; the home only leads to them.
  it("keeps none of what the pages and the account took", async () => {
    await render(<SettingsHome />);

    for (const gone of [
      "home.settings.appearance.title",
      "home.settings.intro.title",
      "home.settings.languages.title",
      "home.settings.plugins.plugins_title",
      "home.settings.storage.music_cache_title",
      "home.settings.storage.delete_all_downloaded_files",
      "home.settings.user_info.token",
      "home.settings.log_out_button",
      "pairing.pair_with_phone",
      "quick connect",
    ]) {
      expect([gone, screen.queryByText(gone)]).toEqual([gone, null]);
    }
    expect(leakedPieces()).toEqual([]);
  });
});

describe("the account", () => {
  const rowValue = (id: string) =>
    screen.getByTestId(`setting-row-${id}`).props.accessibilityValue?.text;

  it("names the user and the server", async () => {
    await render(<AccountSettingsPage />);

    expect(rowValue("user")).toBe("Ada");
    expect(rowValue("server")).toBe("https://jellyfin.example.com");
  });

  it("keeps every part of the token hidden", async () => {
    await render(<AccountSettingsPage />);

    expect(rowValue("token")).toBe("home.settings.user_info.token_hidden");
    expect(leakedPieces()).toEqual([]);
  });

  it("copies the token without showing or logging it", async () => {
    const pressedAt = Date.UTC(2026, 11, 6);
    jest.spyOn(Date, "now").mockReturnValue(pressedAt);
    await render(<AccountSettingsPage />);

    await fireEvent.press(screen.getByTestId("setting-copy-token"));

    expect(setStringAsync).toHaveBeenCalledWith(TOKEN, {
      // Android 13 and up preview the clipboard and keyboards offer it: not this.
      android: { isSensitive: true },
      // Set to leave the iPhone's clipboard by itself.
      ios: { expiresAt: new Date(pressedAt + COPIED_TOKEN_LIFETIME_MS) },
    });
    expect(toast.success).toHaveBeenCalledWith(
      "home.settings.user_info.token_copied",
    );
    expect(leakedPieces()).toEqual([]);
  });

  it("says so when the copy fails, still without the token", async () => {
    jest
      .mocked(setStringAsync)
      .mockRejectedValue(new Error(`clipboard refused ${TOKEN}`));
    await render(<AccountSettingsPage />);

    await fireEvent.press(screen.getByTestId("setting-copy-token"));
    await act(async () => {});

    expect(toast.error).toHaveBeenCalledWith(
      "home.settings.user_info.token_copy_failed",
    );
    expect(leakedPieces()).toEqual([]);
  });

  it("says so when the build has no clipboard module", async () => {
    delete nativeModules.ExpoClipboard;
    await render(<AccountSettingsPage />);

    await fireEvent.press(screen.getByTestId("setting-copy-token"));

    expect(setStringAsync).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(
      "home.settings.user_info.token_copy_failed",
    );
    expect(leakedPieces()).toEqual([]);
  });

  it("holds Quick Connect", async () => {
    await render(<AccountSettingsPage />);

    expect(screen.getByText("quick connect")).toBeTruthy();
  });

  // The entry was hidden on iOS while pairing went through a UDP broadcast.
  // Quick Connect needs no local network access, so an iPhone gets it too.
  it.each(["ios", "android"] as const)(
    "offers to log in on a TV from %s",
    async (os) => {
      stubReactNative({ OS: os });
      await render(<AccountSettingsPage />);

      await fireEvent.press(screen.getByTestId("setting-pair-tv"));

      expect(appRouter.push).toHaveBeenCalledWith(
        "/(auth)/(tabs)/(more)/companion-login",
      );
    },
  );

  it("logs out", async () => {
    await render(<AccountSettingsPage />);

    await fireEvent.press(screen.getByTestId("setting-log-out"));

    expect(mockLogout).toHaveBeenCalledTimes(1);
  });
});
