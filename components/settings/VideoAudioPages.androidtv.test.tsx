import { render, screen } from "@testing-library/react-native";
import i18n from "i18next";
import { getDefaultStore } from "jotai";
import { initReactI18next } from "react-i18next";
import { clearMmkv } from "@/test-utils/mmkv";
import { stubReactNative } from "@/test-utils/reactNative";
import en from "@/translations/en.json";
import type { AndroidTVVideoEngine } from "@/utils/atoms/settings";

// The engine's rows of the video player page, where ExoPlayer can be the engine.
jest.mock("react-i18next", () =>
  jest.requireActual("@/test-utils/realI18next"),
);
jest.mock(
  "@/utils/atoms/api",
  () => jest.requireActual("@/test-utils/jellyfinProvider").apiAtomsModule,
);
jest.mock(
  "@/providers/JellyfinProvider",
  () =>
    jest.requireActual("@/test-utils/jellyfinProvider").jellyfinProviderModule,
);
jest.mock("@/providers/GlobalModalProvider", () => ({
  useGlobalModal: () => ({
    showModal: () => undefined,
    hideModal: () => undefined,
    isVisible: false,
  }),
}));
jest.mock("@/providers/SyncPlayProvider", () => ({
  useSyncPlay: () => ({ available: false }),
}));

// The other pages' pieces reach mpv and the Cast at import.
jest.mock("@/components/settings/SubtitlePreview", () => ({
  SubtitlePreview: () => null,
}));
jest.mock("@/components/settings/RemotePlaybackQualitySettings", () => ({
  RemotePlaybackQualitySettings: () => null,
}));
jest.mock("@/components/settings/CastReceiverSettings", () => ({
  CastReceiverSettings: () => null,
}));

// Android TV, the only platform where ExoPlayer can be the engine. Required
// after the platform is set: settings.ts reads it at load.
stubReactNative({ OS: "android", isTV: true });
const { defaultValues, pluginSettingsAtom, settingsAtom } =
  require("@/utils/atoms/settings") as typeof import("@/utils/atoms/settings");
const { VideoPlayerSettingsPage } =
  require("./VideoAudioPages") as typeof import("./VideoAudioPages");

const store = getDefaultStore();

beforeAll(() =>
  i18n.use(initReactI18next).init({
    lng: "en",
    resources: { en: { translation: en } },
    interpolation: { escapeValue: false },
  }),
);

beforeEach(() => {
  clearMmkv();
  store.set(pluginSettingsAtom, undefined);
});

afterEach(() => store.set(settingsAtom, null));

// Changing the engine makes mpv's rows come and go, with their groups.
it.each<[AndroidTVVideoEngine, boolean]>([
  ["mpv", true],
  ["exoplayer", false],
])("with %s, shows or hides mpv's buffer and output", async (engine, shown) => {
  store.set(settingsAtom, { ...defaultValues, videoEngineAndroidTV: engine });
  await render(<VideoPlayerSettingsPage />);

  for (const group of ["buffer", "output"]) {
    expect(screen.queryByTestId(`settings-group-${group}`) !== null).toBe(
      shown,
    );
  }
  expect(screen.getByTestId("setting-row-videoEngineAndroidTV")).toBeTruthy();
  expect(screen.queryByTestId("setting-row-videoPlayer")).toBeNull();
});
