// On real routes, under the app's own guard: choosing a preset opens a sheet in
// a route of its own, and nobody is signed in on the add server form.
import { Stack, useRouter, useSegments } from "expo-router";
import {
  act,
  fireEvent,
  renderRouter,
  screen,
} from "expo-router/testing-library";
import { Provider } from "jotai";
import { useEffect } from "react";
import TVOptionModal from "@/app/(auth)/tv-option-modal";
import TVLoginOptionModal from "@/app/tv-login-option-modal";
import { redirectForAuth, userAtom } from "@/providers/JellyfinProvider";
import { stubReactNative } from "@/test-utils/reactNative";
import {
  listenForBack,
  openRoutes,
  pressBack,
} from "@/test-utils/tvModalRoutes";
import { tvOptionModalAtom } from "@/utils/atoms/tvOptionModal";
import { HEADER_PRESETS } from "@/utils/customHeaders";
import { store } from "@/utils/store";
import { TVAddServerForm } from "./TVAddServerForm";

// The unit config maps expo-router to a stub with no navigators, and this
// spec renders real routes: it takes the package itself, which loads in Jest.
jest.mock("expo-router", () => jest.requireActual("expo-router/build/index"));

// The suite stubs it: Back is pressed here, down to the navigator's handler.
jest.mock("@/hooks/useTVBackPress", () =>
  jest.requireActual("@/hooks/useTVBackPress"),
);

jest.mock("@/constants/TVTypography", () => ({
  useScaledTVTypography: () => ({ heading: 30, body: 20, callout: 18 }),
  useTVTextGrowth: () => 1,
}));
jest.mock(
  "@/providers/InactivityProvider",
  () => jest.requireActual("@/test-utils/stubModules").inactivityModule,
);
// The barrel carries every TV component, down to the players.
jest.mock("@/components/tv", () => ({
  TVOptionCard: jest.requireActual("@/components/tv/TVOptionCard").TVOptionCard,
}));
// The provider is only here for its guard.
jest.mock(
  "@/modules/background-downloader/src/BackgroundDownloaderModule",
  () =>
    jest
      .requireActual("@/test-utils/backgroundDownloader")
      .nativeDownloaderModule(),
);
jest.mock("@/utils/atoms/settings", () =>
  jest.requireActual("@/test-utils/settings").makeSettingsModule(),
);
jest.mock("@/hooks/useSeerr", () => ({ useSeerr: () => ({}) }));
jest.mock("@/utils/tvDiscovery/sync", () => ({
  clearTVDiscoverySafely: () => {},
}));

const ADDRESS = "https://jellyfin.example.com";
const PRESET = HEADER_PRESETS[0];

const mockOnBack = jest.fn();

/** What JellyfinProvider does at each change of route. */
const Guard = () => {
  const segments = useSegments() as readonly string[];
  const router = useRouter();
  useEffect(() => {
    const target = redirectForAuth(store.get(userAtom), segments);
    if (target) router.replace(target);
  }, [segments, router]);
  return null;
};

const openPresets = async () => {
  stubReactNative({ OS: "android", isTV: true });
  listenForBack();
  store.set(userAtom, null);
  const app = await renderRouter(
    {
      _layout: () => (
        <Provider store={store}>
          <Guard />
          <Stack />
        </Provider>
      ),
      login: () => (
        <TVAddServerForm onConnect={async () => {}} onBack={mockOnBack} />
      ),
      "(auth)/tv-option-modal": TVOptionModal,
      "tv-login-option-modal": TVLoginOptionModal,
    },
    { initialUrl: "/login" },
  );
  await fireEvent.changeText(
    screen.getByPlaceholderText("server.server_url_placeholder"),
    ADDRESS,
  );
  await fireEvent.press(screen.getByText(/custom_headers.advanced_title/));
  await fireEvent.press(screen.getByText("custom_headers.add_preset"));
  // The cards mount once the sheet has laid out.
  await screen.findByText(PRESET.label);
  return app;
};

afterEach(() => {
  jest.restoreAllMocks();
  mockOnBack.mockClear();
  store.set(tvOptionModalAtom, null);
});

// The sheet was a signed-in route: the guard put a new sign-in page in its
// place, and the form was gone with the address typed.
test("a preset is added to the form it was asked from", async () => {
  const app = await openPresets();

  await fireEvent.press(screen.getByText(PRESET.label));

  expect(openRoutes(app)).toEqual(["login"]);
  expect(screen.getByDisplayValue(ADDRESS)).toBeOnTheScreen();
  for (const { key } of PRESET.headers) {
    expect(screen.getByDisplayValue(key)).toBeOnTheScreen();
  }
});

test("back closes the presets and keeps the form", async () => {
  const app = await openPresets();
  expect(openRoutes(app)).toEqual(["login", "tv-login-option-modal"]);

  await pressBack();
  await act(async () => {});

  expect(openRoutes(app)).toEqual(["login"]);
  expect(mockOnBack).not.toHaveBeenCalled();
  expect(screen.getByDisplayValue(ADDRESS)).toBeOnTheScreen();
});
