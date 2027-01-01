// Each tab that can open a watchlist registers its create and edit sheets as
// modals. The routing spec (utils/tabRoutes.test.ts) stubs every layout, so a
// registration gone would leave it green while the form opens as a plain page.
import { render } from "@testing-library/react-native";
import type { ComponentType, ReactNode } from "react";
import { requireOnPlatform } from "@/test-utils/reactNative";

type ScreenProps = {
  name: string;
  options?: {
    title?: string;
    presentation?: string;
    headerShown?: boolean;
    headerTransparent?: boolean;
  };
};

const mockScreens: ScreenProps[] = [];

jest.mock(
  "react-native-reanimated",
  () => jest.requireActual("@/test-utils/reanimated").reanimatedModule,
);
jest.mock("expo-router", () => {
  const Stack = ({ children }: { children?: ReactNode }) => children;
  Stack.Screen = (props: ScreenProps) => {
    mockScreens.push(props);
    return null;
  };
  return { Stack };
});
// What the layouts draw in their headers, never rendered here.
jest.mock("@/components/cast/OutputButton", () => ({
  OutputButton: () => null,
}));
jest.mock("@/components/music/MiniPlayerTabContent", () => ({
  MiniPlayerTabContent: ({ children }: { children?: ReactNode }) => children,
}));
jest.mock("@/components/syncplay/SyncPlayButton", () => ({
  SyncPlayButton: () => null,
}));
jest.mock("@/providers/SyncPlayProvider", () => ({
  useSyncPlay: () => ({ available: true }),
}));
jest.mock("@/components/PlatformDropdown", () => ({
  PlatformDropdown: () => null,
}));
jest.mock("@/hooks/useAppRouter", () => ({
  __esModule: true,
  default: () => ({ push: jest.fn() }),
}));
jest.mock("@/hooks/useWatchlists", () => ({
  useStreamystatsEnabled: () => true,
}));
jest.mock("@/utils/atoms/settings", () => ({
  useSettings: () => ({
    settings: { libraryOptions: {} },
    updateSettings: jest.fn(),
    pluginSettings: undefined,
  }),
}));

const LAYOUTS: Record<string, () => ComponentType> = {
  "(home)": () => require("@/app/(auth)/(tabs)/(home)/_layout").default,
  "(libraries)": () =>
    require("@/app/(auth)/(tabs)/(libraries)/_layout").default,
  "(search)": () => require("@/app/(auth)/(tabs)/(search)/_layout").default,
  "(more)": () => require("@/app/(auth)/(tabs)/(more)/_layout").default,
  "(pinned)": () => require("@/app/(auth)/(tabs)/(pinned)/_layout").default,
  "(tv-watchlists)": () =>
    require("@/app/(auth)/(tabs)/(tv-watchlists)/_layout").default,
};

describe("watchlist sheets", () => {
  beforeEach(() => {
    mockScreens.length = 0;
  });

  test.each(Object.keys(LAYOUTS))(
    "%s opens the create and edit sheets as modals",
    async (tab) => {
      const Layout = LAYOUTS[tab]();
      await render(<Layout />);

      const presentation = (name: string) =>
        mockScreens.find((screen) => screen.name === name)?.options
          ?.presentation;
      expect(presentation("watchlists/create")).toBe("modal");
      expect(presentation("watchlists/edit/[watchlistId]")).toBe("modal");
    },
  );
});

// An undeclared screen shows its route name as the title.
describe("a video playlist", () => {
  beforeEach(() => {
    mockScreens.length = 0;
  });

  test.each(["(home)", "(libraries)", "(search)", "(more)", "(pinned)"])(
    "%s registers its page with an empty title",
    async (tab) => {
      const Layout = LAYOUTS[tab]();
      await render(<Layout />);

      const page = mockScreens.find(
        (screen) => screen.name === "playlist/[libraryId]",
      );
      expect(page?.options).toMatchObject({ title: "", headerShown: true });
    },
  );
});

const TV_LAYOUTS: Record<string, () => ComponentType> = {
  "(tv-favorites)": () =>
    require("@/app/(auth)/(tabs)/(tv-favorites)/_layout").default,
  "(tv-settings)": () =>
    require("@/app/(auth)/(tabs)/(tv-settings)/_layout").default,
  "(tv-watchlists)": () =>
    require("@/app/(auth)/(tabs)/(tv-watchlists)/_layout").default,
};

// A visible header bar makes UINavigationController frame the stack at the
// bar's height first, then relayout full-screen — the upward jump on mount.
describe("tv tab index screens", () => {
  beforeEach(() => {
    mockScreens.length = 0;
  });

  test.each(Object.keys(TV_LAYOUTS))(
    "%s registers index without a navigation bar",
    async (tab) => {
      const Layout = TV_LAYOUTS[tab]();
      await render(<Layout />);

      const index = mockScreens.find((screen) => screen.name === "index");
      expect(index?.options?.headerShown).toBe(false);
      expect(index?.options?.headerTransparent).toBe(true);
    },
  );

  test("stackScreenOptions hides the header on TV", () => {
    const options = requireOnPlatform(
      { OS: "ios", isTV: true },
      () =>
        require("@/components/stacks/NestedTabPageStack").stackScreenOptions,
    );
    expect(options.headerShown).toBe(false);
    expect(options.headerTransparent).toBe(true);
  });
});

// Android's header is clear on every page, with a fill behind each button. iOS
// keeps the system's own, and a TV shows none.
describe("the header of every page", () => {
  const optionsOn = (platform: { OS: "ios" | "android"; isTV?: boolean }) =>
    requireOnPlatform(platform, () => {
      const stack = require("@/components/stacks/NestedTabPageStack");
      const { clearHeaderStack } = require("@/components/common/ClearHeader");
      return {
        stack: stack.stackScreenOptions,
        pages: Object.values(stack.nestedTabPageScreenOptions) as NonNullable<
          ScreenProps["options"]
        >[],
        layout: clearHeaderStack.screenLayout,
      };
    });

  test("is clear on Android, and draws its own back button and title", () => {
    const { stack, pages, layout } = optionsOn({ OS: "android" });
    expect(stack).toMatchObject({
      headerTransparent: true,
      headerLeft: expect.any(Function),
      headerTitle: expect.any(Function),
    });
    expect(pages.every((page) => page.headerTransparent)).toBe(true);
    expect(layout).toBeDefined();
  });

  test.each([
    { OS: "ios" },
    { OS: "ios", isTV: true },
    { OS: "android", isTV: true },
  ] as const)("is the system's own on %j", (platform) => {
    const { stack, layout } = optionsOn(platform);
    expect(stack).not.toHaveProperty("headerLeft");
    expect(stack).not.toHaveProperty("headerTitle");
    expect(layout).toBeUndefined();
  });
});
